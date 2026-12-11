import { accessConversation } from "./calls.store.js";
import { callError } from "./call-errors.js";

export function createCustomerDashboardStore(db) {
  return {
    async customerDashboard(userId) {
      const rows = (
        await db.query(
          `SELECT c.id, c.status, c.demo_session_id, c.created_at, c.ended_at,
                  c.resolution_status, c.resolution_note, c.customer_satisfied, c.customer_feedback,
                  p.id AS product_id, p.name AS product_name, p.url AS product_url,
                  a.id AS agent_id, a.name AS agent_name,
                  o.name AS organization_name,
                  cs.started_at, cs.ended_at AS call_ended_at, cs.duration_seconds,
                  da.summary AS analytics_summary, da.questions_asked, da.confusion_points,
                  da.handoff_events, da.product_insights, da.outcome AS analytics_outcome,
                  dbk.mode AS booking_mode, dbk.goal AS booking_goal, dbk.company AS booking_company,
                  COALESCE(
                    (SELECT jsonb_agg(
                       jsonb_build_object(
                         'id', m.id,
                         'sequence', m.sequence,
                         'senderType', m.sender_type,
                         'content', m.content,
                         'createdAt', m.created_at
                       ) ORDER BY m.sequence ASC
                     )
                     FROM conversation_messages m
                     WHERE m.conversation_id = c.id AND m.audience = 'all'),
                    '[]'::jsonb
                  ) AS messages,
                  COALESCE(
                    (SELECT jsonb_agg(DISTINCT u.name)
                     FROM conversation_participants cp
                     JOIN users u ON u.id = cp.user_id
                     WHERE cp.conversation_id = c.id AND cp.participant_type = 'human'),
                    '[]'::jsonb
                  ) AS teammates
           FROM conversations c
           JOIN products p ON p.id = c.product_id
           JOIN ai_agents a ON a.id = c.ai_agent_id
           JOIN organizations o ON o.id = c.organization_id
           LEFT JOIN call_sessions cs ON cs.conversation_id = c.id
           LEFT JOIN demo_analytics da ON da.conversation_id = c.id
           LEFT JOIN demo_bookings dbk ON dbk.conversation_id = c.id
           WHERE c.customer_id = $1
           ORDER BY c.created_at DESC
           LIMIT 100`,
          [userId],
        )
      ).rows;

      const isSatisfied = (row) =>
        row.customer_satisfied === true ||
        (row.customer_satisfied === null && row.resolution_status === "resolved");

      const byUrl = new Map();
      for (const row of rows) {
        const key = row.product_url;
        if (!byUrl.has(key)) {
          byUrl.set(key, {
            productId: row.product_id,
            productName: row.product_name,
            productUrl: row.product_url,
            organizationName: row.organization_name,
            totalCalls: 0,
            satisfiedCalls: 0,
            lastVisitedAt: new Date(row.created_at).toISOString(),
            sessions: [],
          });
        }
        const group = byUrl.get(key);
        group.totalCalls += 1;
        if (isSatisfied(row)) group.satisfiedCalls += 1;
        group.sessions.push({
          id: row.id,
          demoSessionId: row.demo_session_id,
          status: row.status,
          agentName: row.agent_name,
          createdAt: new Date(row.created_at).toISOString(),
          endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
          durationSeconds: row.duration_seconds ?? null,
          resolutionStatus: row.resolution_status,
          customerSatisfied: row.customer_satisfied,
          customerFeedback: row.customer_feedback,
          satisfied: isSatisfied(row),
          teammates: row.teammates || [],
          bookingMode: row.booking_mode || "solo",
          goal: row.booking_goal || "",
          analyticsSummary: row.analytics_summary || null,
          questionsAsked: row.questions_asked || [],
          confusionPoints: row.confusion_points || [],
          productInsights: row.product_insights || [],
          messages: row.messages || [],
        });
      }

      const historyByProduct = [...byUrl.values()];
      const stats = {
        attendedCalls: rows.length,
        satisfiedCalls: rows.filter(isSatisfied).length,
        activeCalls: rows.filter((r) => !r.ended_at).length,
        productsExplored: historyByProduct.length,
      };

      return { stats, historyByProduct };
    },

    async setCustomerSatisfaction(userId, conversationId, satisfied, feedback = null) {
      const access = await accessConversation(db, userId, conversationId);
      if (access.participantRole !== "customer")
        throw callError(403, "Only the customer can rate satisfaction.");
      if (typeof satisfied !== "boolean")
        throw callError(400, "Specify whether you were satisfied.");
      const row = (
        await db.query(
          `UPDATE conversations
           SET customer_satisfied = $2,
               customer_feedback = $3,
               updated_at = now()
           WHERE id = $1 AND customer_id = $4
           RETURNING id, customer_satisfied, customer_feedback`,
          [conversationId, satisfied, feedback, userId],
        )
      ).rows[0];
      return row;
    },
  };
}
