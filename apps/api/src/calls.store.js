import { randomUUID } from "node:crypto";
import { transaction } from "./transaction.js";
import { callError } from "./call-errors.js";
import { toSpeechText } from "./speech.js";

export const presentSharedState = (row, productUrl = null) => {
  if (!row) return null;
  const state = row.browser_state && typeof row.browser_state === "object" ? row.browser_state : {};
  const prodUrl = state.current_product_url || productUrl || null;
  return {
    conversation_id: row.id,
    browser_session_id: row.browser_session_id || row.id,
    current_product_url: prodUrl,
    current_page_url: state.current_page_url || prodUrl,
    current_page_title: state.current_page_title || null,
    current_section: state.current_section || "overview",
    last_customer_question: state.last_customer_question || null,
    last_browser_action: state.last_browser_action || null,
    last_action_status: state.last_action_status || null,
    last_extracted_content: state.last_extracted_content || null,
    last_screenshot: state.last_screenshot || null,
    human_agent_active: row.current_handler_type === "human" || row.status === "human_active",
    updated_at: state.updated_at || new Date(row.updated_at).toISOString(),
  };
};

export const presentMessage = (row) =>
  row && {
    id: row.id,
    sequence: Number(row.sequence),
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderType: row.sender_type,
    clientMessageId: row.client_message_id,
    type: row.message_type,
    audience: row.audience,
    content: row.content,
    displayText: row.metadata?.displayText || row.content,
    speechText: row.metadata?.speechText || toSpeechText(row.content),
    metadata: row.metadata,
    createdAt: new Date(row.created_at).toISOString(),
  };
export async function callEvent(tx, id, type, payload = {}) {
  await tx.query(
    "INSERT INTO conversation_events(conversation_id,event_type,payload) VALUES($1,$2,$3::jsonb)",
    [id, type, JSON.stringify(payload)],
  );
}
export async function setCallState(
  tx,
  conversation,
  status,
  handler = conversation.current_handler_type,
  handlerId = conversation.current_handler_id,
  bump = true,
) {
  const row = (
    await tx.query(
      "UPDATE conversations SET status=$2,current_handler_type=$3,current_handler_id=$4,control_epoch=control_epoch+$5,updated_at=now(),last_activity_at=now() WHERE id=$1 RETURNING *",
      [conversation.id, status, handler, handlerId, bump ? 1 : 0],
    )
  ).rows[0];
  await tx.query(
    "UPDATE call_sessions SET status=$2 WHERE conversation_id=$1",
    [conversation.id, status],
  );
  await callEvent(tx, conversation.id, "call:state", {
    status,
    handler,
    handlerId,
    epoch: row.control_epoch,
  });
  return row;
}
export async function lockConversation(tx, id) {
  const row = (
    await tx.query("SELECT * FROM conversations WHERE id=$1 FOR UPDATE", [id])
  ).rows[0];
  if (!row) throw callError(404, "Conversation not found.", "not_found");
  return row;
}
export async function accessConversation(db, userId, id, preview = false) {
  const row = (await db.query("SELECT * FROM conversations WHERE id=$1", [id]))
    .rows[0];
  if (!row) throw callError(404, "Conversation not found.", "not_found");
  if (row.customer_id === userId)
    return { ...row, participantRole: "customer" };
  const member = (
    await db.query(
      "SELECT role,department FROM organization_members WHERE organization_id=$1 AND user_id=$2",
      [row.organization_id, userId],
    )
  ).rows[0];
  if (member) {
    const participant = (
      await db.query(
        "SELECT id,left_at FROM conversation_participants WHERE conversation_id=$1 AND user_id=$2 AND participant_type='human'",
        [id, userId],
      )
    ).rows[0];
    if (
      participant &&
      (row.ended_at ||
        (!participant.left_at && row.current_handler_id === userId))
    )
      return { ...row, participantRole: "human" };
    if (preview) {
      const request = (
        await db.query(
          "SELECT id FROM human_handoff_requests WHERE conversation_id=$1 AND status IN ('waiting','assigned','accepted') AND ($2='owner' OR department=$3)",
          [id, member.role, member.department],
        )
      ).rows[0];
      if (request) return { ...row, participantRole: "support_preview" };
    }
  }
  throw callError(404, "Conversation not found.", "not_found");
}
export async function insertCallMessage(
  tx,
  {
    id = randomUUID(),
    conversationId,
    senderId = null,
    senderType,
    clientMessageId = null,
    type = "text",
    audience = "all",
    content,
    metadata = {},
  },
) {
  const row = (
    await tx.query(
      "INSERT INTO conversation_messages(id,conversation_id,sender_id,sender_type,client_message_id,message_type,audience,content,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT DO NOTHING RETURNING *",
      [
        id,
        conversationId,
        senderId,
        senderType,
        clientMessageId,
        type,
        audience,
        content,
        JSON.stringify(metadata),
      ],
    )
  ).rows[0];
  return presentMessage(row);
}

export function createCallStore(db) {
  return {
    async reserveCallIntroduction(userId, id) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        if (access.participantRole !== "customer")
          throw callError(
            403,
            "Only the customer can begin this demonstration.",
          );
        const call = (
          await tx.query(
            "SELECT metadata FROM call_sessions WHERE conversation_id=$1",
            [id],
          )
        ).rows[0];
        if (
          row.ended_at ||
          row.current_handler_type !== "ai" ||
          row.control_epoch !== 0 ||
          call.metadata.introductionStarted
        )
          return null;
        const turnId = randomUUID();
        await tx.query(
          "UPDATE call_sessions SET metadata=metadata||'{\"introductionStarted\":true}'::jsonb WHERE conversation_id=$1",
          [id],
        );
        const conversation = (
          await tx.query(
            "UPDATE conversations SET control_epoch=control_epoch+1,ai_turn_id=$2 WHERE id=$1 RETURNING *",
            [id, turnId],
          )
        ).rows[0];
        return {
          conversation,
          message: {
            id: turnId,
            content:
              "Introduce this website and explain its main sections, products, or offerings clearly in natural conversational language using the supplied product evidence and live page observations.",
            metadata: { kind: "introduction" },
          },
        };
      });
    },
    async browserNarration(demoId, runId, event) {
      return transaction(db, async (tx) => {
        const linked = (
          await tx.query(
            "SELECT * FROM conversations WHERE demo_session_id=$1 AND ended_at IS NULL FOR UPDATE",
            [demoId],
          )
        ).rows[0];
        if (!linked) return null;
        await tx.query(
          "UPDATE browser_demo_runs SET control_state='paused',control_ack='paused' WHERE id=$1 AND status IN ('running','waiting_input')",
          [runId],
        );
        if (linked.current_handler_type !== "ai") return null;
        const message = await insertCallMessage(tx, {
          conversationId: linked.id,
          senderType: "ai",
          content: `I've opened “${event.after.title.slice(0, 180)}”. ${(event.after.headings || []).length ? `The visible sections include ${event.after.headings.slice(0, 3).join(", ")}. ` : ""}Here is what the page says: “${event.after.text.replace(/\s+/g, " ").slice(0, 350)}”.`,
          metadata: {
            kind: "browser_narration",
            epoch: linked.control_epoch,
            replyTo: `browser:${runId}:${event.sequence}`,
            displayText: `I've opened “${event.after.title.slice(0, 180)}”. ${(event.after.headings || []).length ? `The visible sections include ${event.after.headings.slice(0, 3).join(", ")}. ` : ""}Here is what the page says: “${event.after.text.replace(/\s+/g, " ").slice(0, 350)}”.`,
            speechText: toSpeechText(`I've opened ${event.after.title.slice(0, 120)}.`),
            browser: { runId, sequence: event.sequence, url: event.after.url },
          },
        });
        return { id: linked.id, message };
      });
    },
    async privateAssistance(userId, id, answer) {
      return transaction(db, async (tx) => {
        await lockConversation(tx, id);
        const access = await accessConversation(tx, userId, id);
        if (
          access.participantRole !== "human" ||
          access.current_handler_type !== "human"
        )
          throw callError(409, "Human control changed.");
        return insertCallMessage(tx, {
          conversationId: id,
          senderType: "ai",
          audience: "support",
          content: answer.message,
          metadata: { kind: "private_assistance", answer },
        });
      });
    },
    async expiredCalls() {
      return (
        await db.query(
          "SELECT id,customer_id FROM conversations WHERE ended_at IS NULL AND (last_activity_at<now()-interval '15 minutes' OR created_at<now()-interval '2 hours') LIMIT 50",
        )
      ).rows;
    },
    async heartbeatCall(userId, id) {
      const access = await accessConversation(db, userId, id);
      if (access.ended_at) return;
      await db.query(
        "UPDATE conversations SET last_activity_at=now() WHERE id=$1",
        [id],
      );
    },
    async reserveVoiceInput(id, userId, key, hash) {
      const row = (
        await db.query(
          "INSERT INTO call_voice_inputs(conversation_id,user_id,client_message_id,audio_hash,status) VALUES($1,$2,$3,$4,'processing') ON CONFLICT DO NOTHING RETURNING *",
          [id, userId, key, hash],
        )
      ).rows[0];
      return row
        ? { ...row, created: true }
        : (
            await db.query(
              "SELECT * FROM call_voice_inputs WHERE conversation_id=$1 AND user_id=$2 AND client_message_id=$3",
              [id, userId, key],
            )
          ).rows[0];
    },
    async finishVoiceInput(id, userId, key, transcript) {
      await db.query(
        "UPDATE call_voice_inputs SET status=$4,transcript=$5 WHERE conversation_id=$1 AND user_id=$2 AND client_message_id=$3",
        [id, userId, key, transcript ? "complete" : "failed", transcript],
      );
    },
    async callMessage(id, messageId) {
      return presentMessage(
        (
          await db.query(
            "SELECT * FROM conversation_messages WHERE conversation_id=$1 AND id=$2",
            [id, messageId],
          )
        ).rows[0],
      );
    },
    async callAccess(userId, id, preview = false) {
      return accessConversation(db, userId, id, preview);
    },
    async startCall(
      userId,
      { agentId, clientRequestId, company = "", goal = "" },
    ) {
      return transaction(db, async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        const prior = (
          await tx.query(
            "SELECT * FROM conversations WHERE customer_id=$1 AND client_request_id=$2",
            [userId, clientRequestId],
          )
        ).rows[0];
        if (prior) {
          if (prior.ai_agent_id !== agentId)
            throw callError(
              409,
              "This call request was already used for another agent.",
            );
          return { id: prior.id, created: false };
        }
        if (
          (
            await tx.query(
              "SELECT id FROM conversations WHERE customer_id=$1 AND ended_at IS NULL",
              [userId],
            )
          ).rows[0]
        )
          throw callError(
            409,
            "You already have an active conversation. Reconnect to it before starting another.",
            "active_call",
          );
        const agent = (
          await tx.query(
            "SELECT a.*,p.name AS product_name,p.url AS product_url FROM ai_agents a JOIN products p ON p.id=a.product_id AND p.organization_id=a.organization_id WHERE a.id=$1 AND a.published=true AND p.status='ready'",
            [agentId],
          )
        ).rows[0];
        if (!agent)
          throw callError(
            404,
            "This agent is not published or available.",
            "not_found",
          );
        const user = (
          await tx.query("SELECT id,name,email FROM users WHERE id=$1", [
            userId,
          ])
        ).rows[0];
        const demoId = randomUUID(),
          id = randomUUID(),
          browserSessionId = randomUUID();
        const initialBrowserState = {
          current_product_url: agent.product_url,
          current_page_url: agent.product_url,
          current_page_title: agent.product_name,
          current_section: "overview",
          last_customer_question: null,
          last_browser_action: null,
          last_action_status: null,
          last_extracted_content: null,
          updated_at: new Date().toISOString(),
        };
        const details = {
          productId: agent.product_id,
          productName: agent.product_name,
          productUrl: agent.product_url,
          prospectName: user.name,
          prospectEmail: user.email,
          company,
          goal: goal || "Explore the product",
          mode: "agent",
          ownerEmail: "",
          plan: null,
          planningStatus: "unavailable",
        };
        await tx.query(
          "INSERT INTO demo_sessions(id,user_id,status,details) VALUES($1,$2,'prepared',$3::jsonb)",
          [demoId, userId, JSON.stringify(details)],
        );
        await tx.query(
          "INSERT INTO conversations(id,organization_id,customer_id,product_id,ai_agent_id,demo_session_id,client_request_id,status,current_handler_type,browser_session_id,browser_state) VALUES($1,$2,$3,$4,$5,$6,$7,'ai_connecting','ai',$8,$9::jsonb)",
          [
            id,
            agent.organization_id,
            userId,
            agent.product_id,
            agent.id,
            demoId,
            clientRequestId,
            browserSessionId,
            JSON.stringify(initialBrowserState),
          ],
        );
        await tx.query(
          "INSERT INTO call_sessions(id,conversation_id,status) VALUES($1,$2,'ai_connecting')",
          [randomUUID(), id],
        );
        await tx.query(
          "INSERT INTO conversation_participants(id,conversation_id,user_id,participant_type) VALUES($1,$2,$3,'customer')",
          [randomUUID(), id, userId],
        );
        await callEvent(tx, id, "call:created", {
          agentId,
          customerId: userId,
          demoSessionId: demoId,
        });
        return { id, created: true };
      });
    },
    async readyCall(id) {
      return transaction(db, async (tx) => {
        const conversation = await lockConversation(tx, id);
        if (conversation.status !== "ai_connecting") return null;
        const row = await setCallState(
          tx,
          conversation,
          "ai_active",
          "ai",
          null,
          false,
        );
        const welcome = await insertCallMessage(tx, {
          conversationId: id,
          senderType: "system",
          content:
            "Welcome to MetaMate. Ask a product question, start the browser demo, or request a teammate whenever you need one.",
          metadata: { kind: "welcome", epoch: row.control_epoch },
        });
        return { conversation: row, message: welcome };
      });
    },
    async activeCall(userId) {
      return (
        (
          await db.query(
            "SELECT id FROM conversations WHERE customer_id=$1 AND ended_at IS NULL ORDER BY created_at DESC LIMIT 1",
            [userId],
          )
        ).rows[0]?.id || null
      );
    },
    async callSnapshot(userId, id, preview = false) {
      const access = await accessConversation(db, userId, id, preview);
      const row = (
        await db.query(
          `SELECT c.*,cs.id AS call_session_id,cs.voice_provider,cs.started_at,cs.duration_seconds,a.name AS agent_name,p.name AS product_name,p.url AS product_url,o.name AS organization_name,u.name AS customer_name,u.email AS customer_email,d.details->>'company' AS company
      FROM conversations c JOIN call_sessions cs ON cs.conversation_id=c.id JOIN ai_agents a ON a.id=c.ai_agent_id JOIN products p ON p.id=c.product_id JOIN organizations o ON o.id=c.organization_id JOIN users u ON u.id=c.customer_id JOIN demo_sessions d ON d.id=c.demo_session_id WHERE c.id=$1`,
          [id],
        )
      ).rows[0];
      const handoff =
        (
          await db.query(
            "SELECT * FROM human_handoff_requests WHERE conversation_id=$1 ORDER BY requested_at DESC LIMIT 1",
            [id],
          )
        ).rows[0] || null;
      return {
        id: row.id,
        callSessionId: row.call_session_id,
        demoSessionId: row.demo_session_id,
        status: row.status,
        participantRole: access.participantRole,
        organization: { id: row.organization_id, name: row.organization_name },
        agent: { id: row.ai_agent_id, name: row.agent_name },
        product: {
          id: row.product_id,
          name: row.product_name,
          url: row.product_url,
        },
        customer: {
          id: row.customer_id,
          name: row.customer_name,
          email: row.customer_email,
          company: row.company,
        },
        handler: {
          type: row.current_handler_type,
          userId: row.current_handler_id,
        },
        controlEpoch: row.control_epoch,
        browserEnabled: row.browser_enabled,
        browserSessionId: row.browser_session_id || row.id,
        sharedState: presentSharedState(row, row.product_url),
        handoff,
        createdAt: new Date(row.created_at).toISOString(),
        endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
      };
    },
    async callMessages(
      userId,
      id,
      { before, after, limit = 100, preview = false } = {},
    ) {
      const access = await accessConversation(db, userId, id, preview);
      const support = access.participantRole !== "customer";
      const rows = (
        await db.query(
          `SELECT * FROM conversation_messages WHERE conversation_id=$1 AND ($2 OR audience='all') AND ($3::bigint IS NULL OR sequence<$3) AND ($4::bigint IS NULL OR sequence>$4) ORDER BY sequence ${after ? "ASC" : "DESC"} LIMIT $5`,
          [id, support, before || null, after || null, limit + 1],
        )
      ).rows;
      return {
        messages: (after
          ? rows.slice(0, limit)
          : rows.slice(0, limit).reverse()
        ).map(presentMessage),
        hasMore: rows.length > limit,
      };
    },
    async appendParticipantMessage(
      userId,
      id,
      { clientMessageId, content, type = "text", metadata = {} },
    ) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const conversation = await lockConversation(tx, id);
        if (conversation.ended_at)
          throw callError(409, "This conversation has ended.");
        if (
          access.participantRole === "human" &&
          (conversation.current_handler_type !== "human" ||
            conversation.current_handler_id !== userId)
        )
          throw callError(409, "Human control has changed.");
        const prior = (
          await tx.query(
            "SELECT * FROM conversation_messages WHERE conversation_id=$1 AND sender_id=$2 AND client_message_id=$3",
            [id, userId, clientMessageId],
          )
        ).rows[0];
        if (prior) {
          if (prior.content !== content)
            throw callError(
              409,
              "This message ID was used with different text.",
            );
          return {
            message: presentMessage(prior),
            created: false,
            conversation,
          };
        }
        const message = await insertCallMessage(tx, {
          conversationId: id,
          senderId: userId,
          senderType: access.participantRole,
          clientMessageId,
          type,
          content,
          metadata,
        });
        const epoch =
          conversation.control_epoch +
          (access.participantRole === "customer" &&
          conversation.current_handler_type === "ai"
            ? 1
            : 0);
        const current = (
          await tx.query(
            "UPDATE conversations SET ai_turn_id=CASE WHEN $3 THEN $2::uuid ELSE ai_turn_id END,control_epoch=$4,last_activity_at=now(),updated_at=now() WHERE id=$1 RETURNING *",
            [
              id,
              message.id,
              access.participantRole === "customer" &&
                conversation.current_handler_type === "ai",
              epoch,
            ],
          )
        ).rows[0];
        if (
          access.participantRole === "customer" &&
          conversation.current_handler_type === "ai"
        )
          await tx.query(
            "UPDATE browser_demo_runs SET control_state='paused',control_ack=NULL WHERE session_id=$1 AND status IN ('queued','running','waiting_input')",
            [conversation.demo_session_id],
          );
        return { message, created: true, conversation: current };
      });
    },
    async appendAIReply(id, epoch, replyTo, answer) {
      return transaction(db, async (tx) => {
        const conversation = await lockConversation(tx, id);
        if (
          conversation.ended_at ||
          conversation.current_handler_type !== "ai" ||
          conversation.status !== "ai_active" ||
          conversation.control_epoch !== epoch ||
          conversation.ai_turn_id !== replyTo
        )
          return null;
        const displayText = answer.displayText || answer.message;
        const speechText = answer.speechText || toSpeechText(displayText);
        return insertCallMessage(tx, {
          conversationId: id,
          senderType: "ai",
          content: displayText,
          metadata: { kind: "answer", epoch, replyTo, displayText, speechText, answer },
        });
      });
    },
    async interruptCallAI(userId, id) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        if (
          access.participantRole !== "customer" ||
          row.current_handler_type !== "ai" ||
          row.ended_at
        )
          throw callError(409, "The AI does not currently control this call.");
        const result = (
          await tx.query(
            "UPDATE conversations SET control_epoch=control_epoch+1,ai_turn_id=NULL,last_activity_at=now(),updated_at=now() WHERE id=$1 RETURNING *",
            [id],
          )
        ).rows[0];
        await tx.query(
          "UPDATE browser_demo_runs SET control_state='paused',control_ack=NULL WHERE session_id=$1 AND status IN ('queued','running','waiting_input')",
          [row.demo_session_id],
        );
        await callEvent(tx, id, "ai:interrupted", {
          epoch: result.control_epoch,
        });
        return result;
      });
    },
    async endCall(userId, id, reason = "Call ended",resolutionNote=null) {
      return transaction(db, async (tx) => {
        await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        if(resolutionNote!==null){
          if(row.resolution_status==='resolved'&&row.resolved_by===userId&&row.ended_at)return row;
          if(row.ended_at||row.current_handler_type!=='human'||row.current_handler_id!==userId)throw callError(403,'Only the teammate currently handling this call can mark it resolved.');
          await tx.query("UPDATE conversations SET resolution_status='resolved',resolved_by=$2,resolution_note=$3,resolved_at=now() WHERE id=$1",[id,userId,resolutionNote]);
          await callEvent(tx,id,'support:resolved',{userId,note:resolutionNote});
        }
        if (row.ended_at) return row;
        await tx.query(
          "UPDATE conversations SET status='completed',current_handler_type='none',current_handler_id=NULL,control_epoch=control_epoch+1,ended_at=now(),updated_at=now() WHERE id=$1",
          [id],
        );
        await tx.query(
          "UPDATE call_sessions SET status='completed',ended_at=now(),duration_seconds=greatest(0,extract(epoch FROM now()-started_at)::integer) WHERE conversation_id=$1",
          [id],
        );
        await tx.query(
          "UPDATE human_handoff_requests SET status=CASE WHEN status='accepted' THEN 'resolved' ELSE 'cancelled' END,resolved_at=now() WHERE conversation_id=$1 AND status IN ('waiting','assigned','accepted')",
          [id],
        );
        await tx.query(
          "UPDATE human_agent_presence SET availability_status='available',active_conversation_id=NULL,updated_at=now() WHERE active_conversation_id=$1",
          [id],
        );
        await tx.query(
          "UPDATE conversation_participants SET left_at=now() WHERE conversation_id=$1 AND left_at IS NULL",
          [id],
        );
        await tx.query(
          "UPDATE browser_demo_runs SET status='cancelled',lease_id=NULL,locked_until=NULL,updated_at=now() WHERE session_id=$1 AND status IN ('queued','running','waiting_input')",
          [row.demo_session_id],
        );
        await tx.query(
          "UPDATE browser_demo_questions SET status='expired' WHERE run_id IN (SELECT id FROM browser_demo_runs WHERE session_id=$1) AND status IN ('pending','answered')",
          [row.demo_session_id],
        );
        await callEvent(tx, id, "call:ended", { reason });
        return row;
      });
    },
    async getSharedState(userId, id, preview = false) {
      const access = await accessConversation(db, userId, id, preview);
      const product = (
        await db.query(
          "SELECT url FROM products WHERE id=$1 AND organization_id=$2",
          [access.product_id, access.organization_id],
        )
      ).rows[0];
      return presentSharedState(access, product?.url || null);
    },
    async updateBrowserState(userId, id, patch = {}) {
      return transaction(db, async (tx) => {
        const access = await accessConversation(tx, userId, id);
        const row = await lockConversation(tx, id);
        const product = (
          await tx.query(
            "SELECT url FROM products WHERE id=$1 AND organization_id=$2",
            [access.product_id, access.organization_id],
          )
        ).rows[0];
        const prev = row.browser_state && typeof row.browser_state === "object" ? row.browser_state : {};
        const next = {
          ...prev,
          ...patch,
          current_product_url: patch.current_product_url || prev.current_product_url || product?.url || null,
          updated_at: new Date().toISOString(),
        };
        const updated = (
          await tx.query(
            "UPDATE conversations SET browser_state=$2::jsonb, updated_at=now() WHERE id=$1 RETURNING *",
            [id, JSON.stringify(next)],
          )
        ).rows[0];
        return presentSharedState(updated, product?.url || null);
      });
    },
    async conversationContext(userId, id, preview = false) {
      const access = await accessConversation(db, userId, id, preview);
      const product = (
        await db.query(
          "SELECT p.name,p.url,p.knowledge,p.login_config,p.updated_at FROM products p WHERE p.id=$1 AND p.organization_id=$2",
          [access.product_id, access.organization_id],
        )
      ).rows[0];
      const existing = await this.getChatContext(
        access.customer_id,
        access.demo_session_id,
      );
      const history = (
        await db.query(
          "SELECT * FROM conversation_messages WHERE conversation_id=$1 AND audience='all' ORDER BY sequence DESC LIMIT 40",
          [id],
        )
      ).rows
        .reverse()
        .map(presentMessage);
      return {
        conversation: access,
        product,
        sharedState: presentSharedState(access, product?.url || null),
        observations: existing.observations,
        history,
      };
    },
    async conversationByDemo(demoId) {
      return (
        (
          await db.query(
            "SELECT * FROM conversations WHERE demo_session_id=$1 AND ended_at IS NULL",
            [demoId],
          )
        ).rows[0] || null
      );
    },
  };
}
