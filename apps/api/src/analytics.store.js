import { randomUUID } from "node:crypto";
import { accessConversation } from "./calls.store.js";
import { organizationRole } from "./organizations.store.js";

export function createAnalyticsStore(db) {
  return {
    async generateCallAnalytics(conversationId) {
      const conv = (
        await db.query(
          `SELECT c.*, p.name AS product_name, p.url AS product_url,
                  cu.name AS customer_name, cs.started_at, cs.ended_at AS call_ended_at, cs.duration_seconds
           FROM conversations c
           JOIN products p ON p.id = c.product_id
           JOIN users cu ON cu.id = c.customer_id
           LEFT JOIN call_sessions cs ON cs.conversation_id = c.id
           WHERE c.id = $1`,
          [conversationId],
        )
      ).rows[0];
      if (!conv) return null;

      const messages = (
        await db.query(
          `SELECT id, sequence, sender_id, sender_type, content, metadata, created_at
           FROM conversation_messages
           WHERE conversation_id = $1 AND audience = 'all'
           ORDER BY sequence ASC`,
          [conversationId],
        )
      ).rows;

      const handoffs = (
        await db.query(
          `SELECT h.*, u.name AS teammate_name
           FROM human_handoff_requests h
           LEFT JOIN users u ON u.id = h.assigned_to
           WHERE h.conversation_id = $1
           ORDER BY h.requested_at ASC`,
          [conversationId],
        )
      ).rows;

      const booking = (
        await db.query(
          `SELECT assigned_owner_id FROM demo_bookings WHERE conversation_id = $1`,
          [conversationId],
        )
      ).rows[0];

      const questionsAsked = [];
      const confusionPoints = [];

      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (msg.sender_type !== "customer") continue;
        if (msg.metadata?.kind === "introduction") continue;

        const nextReply = messages.find(
          (m, idx) =>
            idx > i &&
            (m.sender_type === "ai" || m.sender_type === "human") &&
            (!m.metadata?.replyTo || m.metadata.replyTo === msg.id),
        );

        const aiStatus = nextReply?.metadata?.answer?.status || null;
        const requiresHuman = nextReply?.metadata?.answer?.requiresHuman === true;
        const answeredBy =
          nextReply?.sender_type === "human"
            ? "human"
            : requiresHuman || aiStatus === "unsupported"
              ? "escalated"
              : nextReply?.sender_type === "ai"
                ? "ai"
                : "pending";

        questionsAsked.push({
          question: msg.content,
          at: new Date(msg.created_at).toISOString(),
          answeredBy,
          status: aiStatus || (answeredBy === "human" ? "human_answered" : "asked"),
        });

        if (
          aiStatus === "unsupported" ||
          aiStatus === "partial" ||
          requiresHuman
        ) {
          confusionPoints.push({
            question: msg.content,
            reason:
              aiStatus === "unsupported"
                ? "Product knowledge did not cover this question."
                : requiresHuman
                  ? "Required human judgement or custom pricing/setup discussion."
                  : "AI could only partially answer from discovered pages.",
            category: requiresHuman ? "escalation" : "knowledge_gap",
          });
        }
      }

      const handoffEvents = handoffs.map((h) => ({
        id: h.id,
        reason: h.reason,
        reasonCode: h.reason_code,
        department: h.department,
        status: h.status,
        teammateName: h.teammate_name || null,
        requestedAt: h.requested_at ? new Date(h.requested_at).toISOString() : null,
        acceptedAt: h.accepted_at ? new Date(h.accepted_at).toISOString() : null,
      }));

      for (const h of handoffs) {
        if (
          !confusionPoints.some(
            (c) => c.question.toLowerCase() === h.reason.toLowerCase(),
          )
        ) {
          confusionPoints.push({
            question: h.reason,
            reason: `Escalated to ${h.department.replaceAll("_", " ")} (${h.reason_code}).`,
            category: "human_step_in",
          });
        }
      }

      const productInsights = [];
      if (confusionPoints.length > 0) {
        productInsights.push(
          `${confusionPoints.length} topic(s) required clarification or human expertise — consider updating product docs or FAQ for ${conv.product_name}.`,
        );
      }
      if (handoffEvents.length > 0) {
        productInsights.push(
          `A team member stepped in ${handoffEvents.length} time(s) (${handoffEvents.map((e) => e.department.replaceAll("_", " ")).join(", ")}).`,
        );
      } else if (questionsAsked.length > 0) {
        productInsights.push(
          `MetaMate handled all ${questionsAsked.length} prospect question(s) autonomously.`,
        );
      }
      if (conv.resolution_note) {
        productInsights.push(`Teammate resolution note: ${conv.resolution_note}`);
      }

      const durationSeconds =
        conv.duration_seconds ??
        (conv.ended_at && conv.started_at
          ? Math.max(
              0,
              Math.round(
                (new Date(conv.ended_at).getTime() -
                  new Date(conv.started_at).getTime()) /
                  1000,
              ),
            )
          : 0);

      const outcome =
        conv.resolution_status === "resolved" ? "resolved" : "completed";

      const summary = `${conv.customer_name} explored ${conv.product_name} (${questionsAsked.length} question(s), ${handoffEvents.length} teammate step-in(s), outcome: ${outcome}).`;

      const assignedOwnerId =
        handoffs.find((h) => h.assigned_to)?.assigned_to ||
        booking?.assigned_owner_id ||
        null;

      const row = (
        await db.query(
          `INSERT INTO demo_analytics(
             id, conversation_id, organization_id, product_id, customer_id, assigned_owner_id,
             duration_seconds, questions_asked, confusion_points, handoff_events, product_insights, summary, outcome
           ) VALUES($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13)
           ON CONFLICT (conversation_id) DO UPDATE SET
             assigned_owner_id = EXCLUDED.assigned_owner_id,
             duration_seconds = EXCLUDED.duration_seconds,
             questions_asked = EXCLUDED.questions_asked,
             confusion_points = EXCLUDED.confusion_points,
             handoff_events = EXCLUDED.handoff_events,
             product_insights = EXCLUDED.product_insights,
             summary = EXCLUDED.summary,
             outcome = EXCLUDED.outcome
           RETURNING *`,
          [
            randomUUID(),
            conversationId,
            conv.organization_id,
            conv.product_id,
            conv.customer_id,
            assignedOwnerId,
            durationSeconds,
            JSON.stringify(questionsAsked),
            JSON.stringify(confusionPoints),
            JSON.stringify(handoffEvents),
            JSON.stringify(productInsights),
            summary,
            outcome,
          ],
        )
      ).rows[0];

      await db.query(
        `UPDATE demo_bookings SET status = 'completed', updated_at = now() WHERE conversation_id = $1 AND status IN ('scheduled', 'active')`,
        [conversationId],
      );

      return row;
    },

    async getCallAnalytics(userId, conversationId) {
      await accessConversation(db, userId, conversationId, true);
      let row = (
        await db.query(
          `SELECT da.*, p.name AS product_name, cu.name AS customer_name, ou.name AS owner_name
           FROM demo_analytics da
           JOIN products p ON p.id = da.product_id
           JOIN users cu ON cu.id = da.customer_id
           LEFT JOIN users ou ON ou.id = da.assigned_owner_id
           WHERE da.conversation_id = $1`,
          [conversationId],
        )
      ).rows[0];
      if (!row) {
        const generated = await this.generateCallAnalytics(conversationId);
        if (generated) {
          row = (
            await db.query(
              `SELECT da.*, p.name AS product_name, cu.name AS customer_name, ou.name AS owner_name
               FROM demo_analytics da
               JOIN products p ON p.id = da.product_id
               JOIN users cu ON cu.id = da.customer_id
               LEFT JOIN users ou ON ou.id = da.assigned_owner_id
               WHERE da.conversation_id = $1`,
              [conversationId],
            )
          ).rows[0];
        }
      }
      return row || null;
    },

    async listOrganizationAnalytics(userId, orgId) {
      await organizationRole(db, userId, orgId);
      return (
        await db.query(
          `SELECT da.*, p.name AS product_name, cu.name AS customer_name, ou.name AS owner_name
           FROM demo_analytics da
           JOIN products p ON p.id = da.product_id
           JOIN users cu ON cu.id = da.customer_id
           LEFT JOIN users ou ON ou.id = da.assigned_owner_id
           WHERE da.organization_id = $1
           ORDER BY da.created_at DESC
           LIMIT 50`,
          [orgId],
        )
      ).rows;
    },
  };
}
