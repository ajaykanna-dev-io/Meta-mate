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

function upcomingSlots(now = new Date()) {
  const slots = [];
  const base = new Date(now);
  base.setMinutes(base.getMinutes() < 30 ? 30 : 60, 0, 0);
  for (let i = 0; i < 6; i++) {
    const start = new Date(base.getTime() + i * 30 * 60000);
    slots.push({
      iso: start.toISOString(),
      label: start.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
      dayLabel:
        start.toDateString() === now.toDateString()
          ? "Today"
          : start.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }),
    });
  }
  return slots;
}

export function createBookingStore(db) {
  return {
    async checkAgentAvailability(agentId, department = "customer_support") {
      const agent = (
        await db.query(
          `SELECT a.id, a.name, a.organization_id, a.product_id, a.support_department, o.name AS organization_name
           FROM ai_agents a
           JOIN organizations o ON o.id = a.organization_id
           WHERE a.id = $1 AND a.published = true`,
          [agentId],
        )
      ).rows[0];
      if (!agent) throw callError(404, "Published agent not found.");

      const targetDept = department || agent.support_department || "customer_support";
      const members = (
        await db.query(
          `SELECT m.user_id, m.role, m.department, u.name,
                  CASE WHEN p.updated_at > now() - interval '75 seconds' THEN p.availability_status ELSE 'offline' END AS online_status,
                  p.active_conversation_id
           FROM organization_members m
           JOIN users u ON u.id = m.user_id
           LEFT JOIN human_agent_presence p ON p.organization_id = m.organization_id AND p.user_id = m.user_id
           WHERE m.organization_id = $1 AND (m.department = $2 OR m.role = 'owner')
           ORDER BY (m.department = $2) DESC,
                    (CASE WHEN p.updated_at > now() - interval '75 seconds' AND p.availability_status = 'available' AND p.active_conversation_id IS NULL THEN 0 ELSE 1 END),
                    (m.role = 'owner') DESC`,
          [agent.organization_id, targetDept],
        )
      ).rows;

      const existingBookings = (
        await db.query(
          `SELECT assigned_owner_id, scheduled_for
           FROM demo_bookings
           WHERE organization_id = $1 AND status IN ('scheduled', 'active') AND scheduled_for >= now() - interval '30 minutes'`,
          [agent.organization_id],
        )
      ).rows;

      const availableNow = members.find(
        (m) => m.online_status === "available" && !m.active_conversation_id,
      );
      const fallbackOwner = availableNow || members[0] || null;
      const slots = upcomingSlots().map((slot) => {
        const slotMs = new Date(slot.iso).getTime();
        const freeMember = members.find(
          (m) =>
            !existingBookings.some(
              (b) =>
                b.assigned_owner_id === m.user_id &&
                Math.abs(new Date(b.scheduled_for).getTime() - slotMs) < 29 * 60000,
            ),
        );
        return {
          ...slot,
          available: Boolean(freeMember),
          ownerName: freeMember?.name || null,
        };
      });

      return {
        agentId: agent.id,
        department: targetDept,
        liveAvailable: Boolean(availableNow),
        recommendedOwner: fallbackOwner
          ? {
              id: fallbackOwner.user_id,
              name: fallbackOwner.name,
              department: fallbackOwner.department,
              role: fallbackOwner.role,
              onlineStatus: fallbackOwner.online_status,
            }
          : null,
        slots,
      };
    },

    async createBooking(
      userId,
      { agentId, mode = "assisted", department, scheduledFor, goal = "", company = "" },
    ) {
      return transaction(db, async (tx) => {
        const agent = (
          await tx.query(
            `SELECT a.id, a.organization_id, a.product_id, a.support_department, a.name AS agent_name, p.name AS product_name
             FROM ai_agents a
             JOIN products p ON p.id = a.product_id
             WHERE a.id = $1 AND a.published = true`,
            [agentId],
          )
        ).rows[0];
        if (!agent) throw callError(404, "Published agent not found.");

        const targetDept = department || agent.support_department || "customer_support";
        const scheduledDate = scheduledFor ? new Date(scheduledFor) : new Date();
        if (Number.isNaN(scheduledDate.getTime()))
          throw callError(400, "Choose a valid schedule time.");

        let assignedOwner = null;
        if (mode === "assisted") {
          const candidates = (
            await tx.query(
              `SELECT m.user_id, m.role, m.department, u.name,
                      CASE WHEN p.updated_at > now() - interval '75 seconds' THEN p.availability_status ELSE 'offline' END AS online_status,
                      p.active_conversation_id
               FROM organization_members m
               JOIN users u ON u.id = m.user_id
               LEFT JOIN human_agent_presence p ON p.organization_id = m.organization_id AND p.user_id = m.user_id
               WHERE m.organization_id = $1 AND m.user_id <> $2 AND (m.department = $3 OR m.role = 'owner')
               ORDER BY (m.department = $3) DESC,
                        (CASE WHEN p.updated_at > now() - interval '75 seconds' AND p.availability_status = 'available' AND p.active_conversation_id IS NULL THEN 0 ELSE 1 END),
                        (m.role = 'owner') DESC`,
              [agent.organization_id, userId, targetDept],
            )
          ).rows;
          assignedOwner = candidates[0] || null;
        }

        const id = randomUUID();
        const calendarEvent = {
          provider: "metamate_calendar",
          slotIso: scheduledDate.toISOString(),
          department: targetDept,
          ownerName: assignedOwner?.name || null,
          mode,
        };

        const row = (
          await tx.query(
            `INSERT INTO demo_bookings(id, organization_id, product_id, ai_agent_id, customer_id, assigned_owner_id, mode, requested_department, scheduled_for, goal, company, status, calendar_event)
             VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'scheduled', $12::jsonb)
             RETURNING *`,
            [
              id,
              agent.organization_id,
              agent.product_id,
              agent.id,
              userId,
              assignedOwner?.user_id || null,
              mode,
              targetDept,
              scheduledDate.toISOString(),
              goal,
              company,
              JSON.stringify(calendarEvent),
            ],
          )
        ).rows[0];

        return {
          booking: {
            ...row,
            agent_name: agent.agent_name,
            product_name: agent.product_name,
            assigned_owner_name: assignedOwner?.name || null,
          },
          assignedOwnerId: assignedOwner?.user_id || null,
        };
      });
    },

    async listCustomerBookings(userId) {
      return (
        await db.query(
          `SELECT b.*, a.name AS agent_name, p.name AS product_name, o.name AS organization_name, u.name AS assigned_owner_name
           FROM demo_bookings b
           JOIN ai_agents a ON a.id = b.ai_agent_id
           JOIN products p ON p.id = b.product_id
           JOIN organizations o ON o.id = b.organization_id
           LEFT JOIN users u ON u.id = b.assigned_owner_id
           WHERE b.customer_id = $1 AND b.status IN ('scheduled', 'active')
           ORDER BY b.scheduled_for ASC`,
          [userId],
        )
      ).rows;
    },

    async listOrganizationBookings(userId, orgId) {
      await organizationRole(db, userId, orgId);
      return (
        await db.query(
          `SELECT b.*, a.name AS agent_name, p.name AS product_name, cu.name AS customer_name, ou.name AS assigned_owner_name,
                  c.status AS call_status, c.ended_at AS call_ended_at
           FROM demo_bookings b
           JOIN ai_agents a ON a.id = b.ai_agent_id
           JOIN products p ON p.id = b.product_id
           JOIN users cu ON cu.id = b.customer_id
           LEFT JOIN users ou ON ou.id = b.assigned_owner_id
           LEFT JOIN conversations c ON c.id = b.conversation_id
           WHERE b.organization_id = $1
             AND b.status IN ('scheduled', 'active')
             AND (c.ended_at IS NULL)
             AND EXISTS (
               SELECT 1 FROM organization_members m
               WHERE m.organization_id = b.organization_id AND m.user_id = $2
                 AND (m.role = 'owner' OR m.department = b.requested_department OR b.assigned_owner_id = $2)
             )
           ORDER BY b.scheduled_for ASC`,
          [orgId, userId],
        )
      ).rows;
    },

    async linkBookingToConversation(userId, bookingId, conversationId) {
      await db.query(
        `UPDATE demo_bookings
         SET conversation_id = $3, status = 'active', updated_at = now()
         WHERE id = $1 AND customer_id = $2 AND status = 'scheduled'`,
        [bookingId, userId, conversationId],
      );
    },

    async joinScheduledDemo(userId, conversationId) {
      return transaction(db, async (tx) => {
        let row = await lockConversation(tx, conversationId);
        await organizationRole(tx, userId, row.organization_id);
        if (userId === row.customer_id)
          throw callError(403, "A different teammate must join the customer call.");
        if (row.ended_at)
          throw callError(409, "This call has already ended.");

        // Check if there is an active handoff first; if so, require standard handoff path or resolve it here
        const existingHandoff = (
          await tx.query(
            "SELECT * FROM human_handoff_requests WHERE conversation_id = $1 AND status IN ('waiting', 'assigned', 'accepted') FOR UPDATE",
            [conversationId],
          )
        ).rows[0];

        if (existingHandoff) {
          return { delegateToAccept: true };
        }

        // Verify booking or department membership
        const booking = (
          await tx.query(
            "SELECT * FROM demo_bookings WHERE conversation_id = $1 FOR UPDATE",
            [conversationId],
          )
        ).rows[0];
        const member = (
          await tx.query(
            "SELECT role, department FROM organization_members WHERE organization_id = $1 AND user_id = $2",
            [row.organization_id, userId],
          )
        ).rows[0];
        if (
          !booking &&
          member.role !== "owner"
        ) {
          throw callError(403, "No scheduled demo or handoff request found for this call.");
        }
        if (
          booking &&
          booking.assigned_owner_id &&
          booking.assigned_owner_id !== userId &&
          member.role !== "owner" &&
          member.department !== booking.requested_department
        ) {
          throw callError(403, "This demo is assigned to another teammate.");
        }

        await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
        const busyElsewhere = (
          await tx.query(
            "SELECT user_id FROM human_agent_presence WHERE user_id = $1 AND active_conversation_id IS NOT NULL AND active_conversation_id <> $2",
            [userId, conversationId],
          )
        ).rows[0];
        if (busyElsewhere)
          throw callError(409, "Finish your other active call first.");

        // Pause browser if it is running so human can step in cleanly
        await tx.query(
          "UPDATE browser_demo_runs SET control_state = 'paused', control_ack = NULL WHERE session_id = $1 AND status IN ('queued', 'running', 'waiting_input')",
          [row.demo_session_id],
        );

        await tx.query(
          "INSERT INTO human_agent_presence(organization_id, user_id, availability_status, active_conversation_id) VALUES($1, $2, 'busy', $3) ON CONFLICT(organization_id, user_id) DO UPDATE SET availability_status = 'busy', active_conversation_id = $3, updated_at = now()",
          [row.organization_id, userId, conversationId],
        );
        await tx.query(
          "INSERT INTO conversation_participants(id, conversation_id, user_id, participant_type) VALUES($1, $2, $3, 'human') ON CONFLICT(conversation_id, user_id) DO UPDATE SET left_at = NULL, joined_at = now()",
          [randomUUID(), conversationId, userId],
        );
        row = await setCallState(tx, row, "human_active", "human", userId);
        const name = (
          await tx.query("SELECT name FROM users WHERE id = $1", [userId])
        ).rows[0].name;
        const message = await insertCallMessage(tx, {
          conversationId,
          senderType: "system",
          content: `${name} joined the live demo alongside MetaMate.`,
        });
        await callEvent(tx, conversationId, "human:joined", {
          userId,
          proactive: true,
        });
        return { ready: true, message };
      });
    },
  };
}
