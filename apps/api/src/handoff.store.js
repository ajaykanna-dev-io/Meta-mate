import { randomUUID } from "node:crypto";
import { transaction } from "./transaction.js";
import { organizationRole } from "./organizations.store.js";
import {
  accessConversation,
  lockConversation,
  setCallState,
  callEvent,
  insertCallMessage,
} from "./calls.store.js";
import { callError } from "./call-errors.js";

async function pauseBrowser(tx, conversation, paused) {
  await tx.query(
    "UPDATE browser_demo_runs SET control_state=$2,control_ack=NULL WHERE session_id=$1 AND status IN ('queued','running','waiting_input')",
    [conversation.demo_session_id, paused ? "paused" : "running"],
  );
}
export function createHandoffStore(db) {
  return {
    async completeCallback(userId, org, requestId) {
      await organizationRole(db, userId, org);
      const row = (
        await db.query(
          "UPDATE human_handoff_requests h SET contact_request=jsonb_set(contact_request,'{completed}','true'::jsonb) WHERE organization_id=$1 AND id=$2 AND contact_request IS NOT NULL AND EXISTS(SELECT 1 FROM organization_members m WHERE m.organization_id=h.organization_id AND m.user_id=$3 AND (m.role='owner' OR m.department=h.department)) RETURNING conversation_id",
          [org, requestId, userId],
        )
      ).rows[0];
      if (!row) throw callError(404, "Callback request not found.");
      await callEvent(db, row.conversation_id, "handoff:callback_completed", {
        userId,
      });
      return { saved: true };
    },
    async disconnectedHuman(userId) {
      const affected = [];
      for (const item of (
        await db.query(
          "SELECT id FROM conversations WHERE current_handler_id=$1 AND status='human_active' AND ended_at IS NULL",
          [userId],
        )
      ).rows) {
        const result = await transaction(db, async (tx) => {
          const row = await lockConversation(tx, item.id);
          if (row.current_handler_id !== userId || row.ended_at) return null;
          await tx.query(
            "UPDATE human_handoff_requests SET status='waiting',assigned_to=NULL,accepted_at=NULL WHERE conversation_id=$1 AND status='accepted'",
            [row.id],
          );
          await tx.query(
            "UPDATE conversation_participants SET left_at=now() WHERE conversation_id=$1 AND user_id=$2",
            [row.id, userId],
          );
          await tx.query(
            "UPDATE human_agent_presence SET active_conversation_id=NULL,availability_status='offline',updated_at=now() WHERE active_conversation_id=$1",
            [row.id],
          );
          await setCallState(tx, row, "waiting_for_human", "paused", null);
          const message = await insertCallMessage(tx, {
            conversationId: row.id,
            senderType: "system",
            content:
              "Your teammate disconnected. Your conversation is preserved and the handoff is waiting again. You can wait, request a callback, or return to AI.",
          });
          await callEvent(tx, row.id, "human:left", {
            userId,
            reason: "disconnected",
          });
          return { id: row.id, message };
        });
        if (result) affected.push(result);
      }
      return affected;
    },
    async supportPresence(userId, org, status) {
      await organizationRole(db, userId, org);
      return (
        await db.query(
          `INSERT INTO human_agent_presence(organization_id,user_id,availability_status) VALUES($1,$2,$3) ON CONFLICT(organization_id,user_id) DO UPDATE SET availability_status=CASE WHEN human_agent_presence.active_conversation_id IS NULL THEN $3 ELSE 'busy' END,updated_at=now() RETURNING *`,
          [org, userId, status],
        )
      ).rows[0];
    },
    async supportQueue(userId, org) {
      await organizationRole(db, userId, org);
      return (
        await db.query(
          `SELECT h.*,c.ended_at AS call_ended_at,u.name AS customer_name,d.details->>'company' AS company,p.name AS product_name,a.name AS agent_name FROM human_handoff_requests h JOIN conversations c ON c.id=h.conversation_id JOIN users u ON u.id=c.customer_id JOIN demo_sessions d ON d.id=c.demo_session_id JOIN products p ON p.id=c.product_id JOIN ai_agents a ON a.id=c.ai_agent_id WHERE h.organization_id=$1 AND EXISTS(SELECT 1 FROM organization_members m WHERE m.organization_id=h.organization_id AND m.user_id=$2 AND (m.role='owner' OR m.department=h.department)) AND (h.status IN ('waiting','assigned') OR h.status='accepted' AND h.assigned_to=$2 OR h.contact_request IS NOT NULL AND h.contact_request->>'completed' IS DISTINCT FROM 'true') ORDER BY h.requested_at`,
          [org, userId],
        )
      ).rows;
    },
    async requestHandoff(
      userId,
      id,
      { reason, reasonCode = "customer_request", summary, expectedEpoch },
    ) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        let row = await lockConversation(tx, id);
        if (access.participantRole !== "customer" || row.ended_at)
          throw callError(409, "This call cannot request a handoff.");
        if (
          expectedEpoch !== undefined &&
          (row.control_epoch !== expectedEpoch ||
            row.current_handler_type !== "ai")
        )
          return { created: false, notifications: [] };
        const existing = (
          await tx.query(
            "SELECT * FROM human_handoff_requests WHERE conversation_id=$1 AND status IN ('waiting','assigned','accepted')",
            [id],
          )
        ).rows[0];
        if (existing)
          return { request: existing, notifications: [], created: false };
        const requestId = randomUUID();
        const department = (
          await tx.query(
            "SELECT support_department FROM ai_agents WHERE id=$1",
            [row.ai_agent_id],
          )
        ).rows[0].support_department;
        await tx.query(
          "INSERT INTO human_handoff_requests(id,conversation_id,organization_id,requested_by,reason_code,reason,summary,status,department) VALUES($1,$2,$3,$4,$5,$6,$7,'waiting',$8)",
          [
            requestId,
            id,
            row.organization_id,
            userId,
            reasonCode,
            reason,
            summary,
            department,
          ],
        );
        row = await setCallState(tx, row, "waiting_for_human", "paused", null);
        await pauseBrowser(tx, row, true);
        const available = (
          await tx.query(
            "SELECT p.user_id FROM human_agent_presence p JOIN organization_members m ON m.organization_id=p.organization_id AND m.user_id=p.user_id WHERE p.organization_id=$1 AND p.user_id<>$2 AND (m.department=$3 OR m.role='owner') AND p.availability_status='available' AND p.active_conversation_id IS NULL AND p.updated_at>now()-interval '75 seconds' ORDER BY (m.department=$3) DESC,p.updated_at DESC LIMIT 1 FOR UPDATE OF p SKIP LOCKED",
            [row.organization_id, userId, department],
          )
        ).rows[0];
        if (available) {
          await tx.query(
            "UPDATE human_handoff_requests SET assigned_to=$2,status='assigned' WHERE id=$1",
            [requestId, available.user_id],
          );
        }
        const members = (
          await tx.query(
            "SELECT user_id FROM organization_members WHERE organization_id=$1 AND user_id<>$2 AND (department=$3 OR role='owner')",
            [row.organization_id, userId, department],
          )
        ).rows;
        for (const member of members)
          await tx.query(
            "INSERT INTO teammate_notifications(id,user_id,organization_id,conversation_id,handoff_id) VALUES($1,$2,$3,$4,$5)",
            [randomUUID(), member.user_id, row.organization_id, id, requestId],
          );
        const message = await insertCallMessage(tx, {
          conversationId: id,
          senderType: "system",
          content: available
            ? "A teammate has been notified. AI assistance is paused while we connect you."
            : "Your request is waiting for a teammate. AI assistance is paused. You can keep waiting, request a callback, or cancel the handoff.",
          metadata: { kind: "handoff_notice", epoch: row.control_epoch },
        });
        await callEvent(tx, id, "handoff:requested", {
          requestId,
          reasonCode,
          assignedTo: available?.user_id || null,
        });
        return {
          request: (
            await tx.query("SELECT * FROM human_handoff_requests WHERE id=$1", [
              requestId,
            ])
          ).rows[0],
          notifications: members.map((item) => item.user_id),
          message,
          created: true,
        };
      });
    },
    async acceptHandoff(userId, id) {
      return transaction(db, async (tx) => {
        let row = await lockConversation(tx, id);
        await organizationRole(tx, userId, row.organization_id);
        if (userId === row.customer_id)
          throw callError(
            403,
            "A different teammate must accept the customer call.",
          );
        const handoff = (
          await tx.query(
            "SELECT * FROM human_handoff_requests WHERE conversation_id=$1 AND status IN ('waiting','assigned','accepted') FOR UPDATE",
            [id],
          )
        ).rows[0];
        if (!handoff || row.ended_at)
          throw callError(409, "This handoff is no longer waiting.");
        const member = (
          await tx.query(
            "SELECT role,department FROM organization_members WHERE organization_id=$1 AND user_id=$2",
            [row.organization_id, userId],
          )
        ).rows[0];
        if (member.role !== "owner" && member.department !== handoff.department)
          throw callError(
            403,
            "This request belongs to a different team department.",
          );
        if (handoff.status === "accepted" && handoff.assigned_to === userId)
          return { ready: row.status === "human_active" };
        if (handoff.status === "accepted")
          throw callError(409, "Another teammate accepted this call.");
        // Serialize acceptance across organizations for the same human as well as per conversation.
        await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        if (
          (
            await tx.query(
              "SELECT user_id FROM human_agent_presence WHERE user_id=$1 AND active_conversation_id IS NOT NULL AND active_conversation_id<>$2",
              [userId, id],
            )
          ).rows[0]
        )
          throw callError(409, "Finish your other active call first.");
        const pending = (
          await tx.query(
            "SELECT id FROM browser_demo_runs WHERE session_id=$1 AND status IN ('running','waiting_input') AND (control_ack IS DISTINCT FROM 'paused' OR control_state<>'paused')",
            [row.demo_session_id],
          )
        ).rows[0];
        if (pending) return { ready: false, waitingForBrowser: true };
        await tx.query(
          "UPDATE human_handoff_requests SET status='accepted',assigned_to=$2,accepted_at=now() WHERE id=$1",
          [handoff.id, userId],
        );
        await tx.query(
          "INSERT INTO human_agent_presence(organization_id,user_id,availability_status,active_conversation_id) VALUES($1,$2,'busy',$3) ON CONFLICT(organization_id,user_id) DO UPDATE SET availability_status='busy',active_conversation_id=$3,updated_at=now()",
          [row.organization_id, userId, id],
        );
        await tx.query(
          "INSERT INTO conversation_participants(id,conversation_id,user_id,participant_type) VALUES($1,$2,$3,'human') ON CONFLICT(conversation_id,user_id) DO UPDATE SET left_at=NULL,joined_at=now()",
          [randomUUID(), id, userId],
        );
        await tx.query(
          "UPDATE teammate_notifications SET read_at=now() WHERE handoff_id=$1 AND user_id=$2",
          [handoff.id, userId],
        );
        row = await setCallState(tx, row, "human_active", "human", userId);
        const name = (
          await tx.query("SELECT name FROM users WHERE id=$1", [userId])
        ).rows[0].name;
        const message = await insertCallMessage(tx, {
          conversationId: id,
          senderType: "system",
          content: `${name} joined your existing conversation. AI assistance is paused.`,
        });
        await callEvent(tx, id, "human:joined", {
          userId,
          handoffId: handoff.id,
        });
        return { ready: true, message };
      });
    },
    async resumeAI(userId, id, { cancel = false } = {}) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        if (row.ended_at) throw callError(409, "This conversation has ended.");
        if (cancel) {
          if (
            access.participantRole !== "customer" ||
            row.current_handler_type === "human"
          )
            throw callError(
              409,
              "Only a waiting customer can cancel the handoff.",
            );
        } else if (
          access.participantRole !== "human" ||
          row.current_handler_id !== userId
        )
          throw callError(403, "The active teammate must return control.");
        await tx.query(
          "UPDATE human_handoff_requests SET status=$2,resolved_at=now() WHERE conversation_id=$1 AND status IN ('waiting','assigned','accepted')",
          [id, cancel ? "cancelled" : "resolved"],
        );
        await tx.query(
          "UPDATE conversation_participants SET left_at=now() WHERE conversation_id=$1 AND participant_type='human' AND left_at IS NULL",
          [id],
        );
        await tx.query(
          "UPDATE human_agent_presence SET active_conversation_id=NULL,availability_status='available',updated_at=now() WHERE active_conversation_id=$1",
          [id],
        );
        await setCallState(tx, row, "ai_active", "ai", null);
        await pauseBrowser(tx, row, false);
        const message = await insertCallMessage(tx, {
          conversationId: id,
          senderType: "system",
          content: cancel
            ? "Handoff cancelled. AI assistance has resumed."
            : "Your teammate returned control to the AI. Your conversation history is preserved.",
        });
        await callEvent(tx, id, "ai:resumed", { userId, cancel });
        return { message };
      });
    },
    async callbackRequest(userId, id, contact) {
      const row = await accessConversation(db, userId, id);
      if (row.participantRole !== "customer")
        throw callError(403, "Customer access is required.");
      const updated = (
        await db.query(
          "UPDATE human_handoff_requests SET contact_request=$2::jsonb WHERE conversation_id=$1 AND status IN ('waiting','assigned') RETURNING id",
          [id, JSON.stringify(contact)],
        )
      ).rows[0];
      if (!updated) throw callError(409, "No waiting handoff exists.");
      await callEvent(db, id, "handoff:callback", { contactRequested: true });
      return { saved: true };
    },
    async interruptBrowser(userId, id, resume = false) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        if (
          access.participantRole !== "customer" ||
          row.current_handler_type !== "ai" ||
          row.ended_at
        )
          throw callError(409, "AI control is required.");
        await pauseBrowser(tx, row, !resume);
        return {};
      });
    },
  };
}
