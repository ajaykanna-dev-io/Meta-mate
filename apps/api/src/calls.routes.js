import { Router } from "express";
import { boundedText, callError, requireUuid } from "./call-errors.js";
import { iceConfiguration } from "./calls.media.js";
import { rateLimit } from "express-rate-limit";

const uuid = (value) => {
  if (!requireUuid(value)) throw callError(400, "Invalid identifier.");
  return value;
};
const department = (value) => {
  const choice = value || "customer_support";
  if (
    ![
      "customer_support",
      "sales",
      "human_resources",
      "operations",
      "product",
    ].includes(choice)
  )
    throw callError(400, "Choose a valid team department.");
  return choice;
};
export function callRoutes(store, service) {
  const router = Router();
  const messages = rateLimit({
    windowMs: 60000,
    limit: 20,
    keyGenerator: (req) => req.user.id,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { message: "Too many questions. Please wait a moment." },
  });
  router.post("/calls/:id/messages", messages);
  router.post("/calls/:id/begin", async (req, res) =>
    res.json(await service.begin(req.user.id, uuid(req.params.id))),
  );
  router.post("/calls/:id/assist", messages);
  router.get("/organizations", async (req, res) =>
    res.json({ organizations: await store.listOrganizations(req.user.id) }),
  );
  router.post("/organizations", async (req, res) =>
    res.status(201).json({
      organization: await store.createOrganization(
        req.user.id,
        boundedText(req.body.name, 100),
      ),
    }),
  );
  router.get("/organizations/:id/members", async (req, res) =>
    res.json({
      members: await store.listOrganizationMembers(
        req.user.id,
        uuid(req.params.id),
      ),
    }),
  );
  router.post("/organizations/:id/members", async (req, res) =>
    res.status(201).json({
      member: await store.addOrganizationMember(
        req.user.id,
        uuid(req.params.id),
        boundedText(req.body.email, 254),
        department(req.body.department),
      ),
    }),
  );
  router.get("/organizations/:id/agents", async (req, res) =>
    res.json({
      agents: await store.listOrganizationAgents(
        req.user.id,
        uuid(req.params.id),
      ),
    }),
  );
  router.post("/organizations/:id/agents", async (req, res) =>
    res.status(201).json({
      agent: await store.publishAgent(req.user.id, uuid(req.params.id), {
        productId: uuid(req.body.productId),
        name: boundedText(req.body.name, 100),
        description: boundedText(req.body.description || "", 1000, false),
        published: req.body.published === true,
        supportDepartment: department(req.body.supportDepartment),
      }),
    }),
  );
  router.patch("/agents/:id", async (req, res) => {
    if (typeof req.body.published !== "boolean")
      throw callError(400, "Specify publication status.");
    res.json({
      agent: await store.updateAgentPublication(
        req.user.id,
        uuid(req.params.id),
        req.body.published,
      ),
    });
  });
  router.get("/catalog/agents", async (req, res) =>
    res.json({ agents: await store.listPublishedAgents() }),
  );
  router.get("/catalog/agents/:id/availability", async (req, res) =>
    res.json(
      await store.checkAgentAvailability(
        uuid(req.params.id),
        req.query.department ? department(req.query.department) : undefined,
      ),
    ),
  );
  router.get("/bookings", async (req, res) =>
    res.json({ bookings: await store.listCustomerBookings(req.user.id) }),
  );
  router.post("/bookings", async (req, res) =>
    res.status(201).json(
      await service.book(req.user.id, {
        agentId: uuid(req.body.agentId),
        mode: req.body.mode === "solo" ? "solo" : "assisted",
        department: req.body.department ? department(req.body.department) : undefined,
        scheduledFor: req.body.scheduledFor || new Date().toISOString(),
        goal: boundedText(req.body.goal || "", 2000, false),
        company: boundedText(req.body.company || "", 200, false),
      }),
    ),
  );
  router.get("/organizations/:id/bookings", async (req, res) =>
    res.json({
      bookings: await store.listOrganizationBookings(
        req.user.id,
        uuid(req.params.id),
      ),
    }),
  );
  router.get("/organizations/:id/analytics", async (req, res) =>
    res.json({
      analytics: await store.listOrganizationAnalytics(
        req.user.id,
        uuid(req.params.id),
      ),
    }),
  );
  router.get("/organizations/:id/queue", async (req, res) =>
    res.json({
      requests: await store.supportQueue(req.user.id, uuid(req.params.id)),
    }),
  );
  router.get('/organizations/:id/dashboard',async(req,res)=>res.json(await store.supportDashboard(req.user.id,uuid(req.params.id))));
  router.post('/calls/:id/resolve',async(req,res)=>res.json(await service.end(req.user.id,uuid(req.params.id),boundedText(req.body.note||'Customer issue fully resolved.',2000))));
  router.post("/organizations/:id/presence", async (req, res) => {
    if (!["available", "away", "offline"].includes(req.body.status))
      throw callError(400, "Invalid presence.");
    res.json({
      presence: await store.supportPresence(
        req.user.id,
        uuid(req.params.id),
        req.body.status,
      ),
    });
  });
  router.post("/calls/:id/handoff", async (req, res) =>
    res.json(
      await service.handoff(
        req.user.id,
        uuid(req.params.id),
        boundedText(req.body.reason || "Customer requested a teammate.", 2000),
      ),
    ),
  );
  router.post("/calls/:id/accept", async (req, res) =>
    res.json(await service.accept(req.user.id, uuid(req.params.id))),
  );
  router.post("/calls/:id/join", async (req, res) =>
    res.json(await service.join(req.user.id, uuid(req.params.id))),
  );
  router.get("/customer/dashboard", async (req, res) =>
    res.json(await store.customerDashboard(req.user.id)),
  );
  router.post("/calls/:id/satisfaction", async (req, res) =>
    res.json({
      satisfaction: await store.setCustomerSatisfaction(
        req.user.id,
        uuid(req.params.id),
        req.body?.satisfied,
        req.body?.feedback ? boundedText(req.body.feedback, 2000, false) : null,
      ),
    }),
  );
  router.get("/calls/:id/analytics", async (req, res) =>
    res.json({
      analytics: await store.getCallAnalytics(req.user.id, uuid(req.params.id)),
    }),
  );
  router.post("/calls/:id/resume", async (req, res) =>
    res.json(
      await service.resume(
        req.user.id,
        uuid(req.params.id),
        req.body.cancel === true,
      ),
    ),
  );
  router.post("/calls/:id/callback", async (req, res) =>
    res.json(
      await store.callbackRequest(req.user.id, uuid(req.params.id), {
        contact: boundedText(req.body.contact, 500),
      }),
    ),
  );
  router.post(
    "/organizations/:id/callbacks/:requestId/complete",
    async (req, res) =>
      res.json(
        await store.completeCallback(
          req.user.id,
          uuid(req.params.id),
          uuid(req.params.requestId),
        ),
      ),
  );
  router.post("/calls/:id/interrupt", async (req, res) => {
    await store.interruptCallAI(req.user.id, uuid(req.params.id));
    service.emit(req.params.id, "ai:paused", {});
    res.json({ ok: true });
  });
  router.post("/calls/:id/browser/resume", async (req, res) =>
    res.json(
      await store.interruptBrowser(req.user.id, uuid(req.params.id), true),
    ),
  );
  router.get("/calls/:id/media", async (req, res) => {
    await store.callAccess(req.user.id, uuid(req.params.id));
    res.json(iceConfiguration(req.user.id));
  });
  router.get("/calls/:id/browser", async (req, res) => {
    const access = await store.callAccess(req.user.id, uuid(req.params.id));
    res.json({
      runs: await store.listBrowserDemos(
        access.customer_id,
        access.demo_session_id,
      ),
    });
  });
  router.post("/calls/:id/assist", async (req, res) =>
    res.json(
      await service.assist(
        req.user.id,
        uuid(req.params.id),
        boundedText(req.body.question, 2000),
      ),
    ),
  );
  router.post("/calls/start", async (req, res) =>
    res.status(201).json(
      await service.start(req.user.id, {
        agentId: uuid(req.body.agentId),
        clientRequestId: uuid(req.body.clientRequestId),
        bookingId: req.body.bookingId ? uuid(req.body.bookingId) : undefined,
        company: boundedText(req.body.company || "", 200, false),
        goal: boundedText(req.body.goal || "", 2000, false),
      }),
    ),
  );
  router.get("/calls/active", async (req, res) => {
    const id = await store.activeCall(req.user.id);
    res.json({
      conversation: id ? await store.callSnapshot(req.user.id, id) : null,
    });
  });
  router.get("/calls/:id", async (req, res) =>
    res.json({
      conversation: await store.callSnapshot(
        req.user.id,
        uuid(req.params.id),
        true,
      ),
    }),
  );
  router.get("/calls/:id/messages", async (req, res) => {
    const before = req.query.before,
      after = req.query.after;
    if (
      [before, after].some(
        (value) => value !== undefined && !/^\d{1,15}$/.test(value),
      )
    )
      throw callError(400, "Invalid cursor.");
    res.json(
      await store.callMessages(req.user.id, uuid(req.params.id), {
        before,
        after,
        preview: true,
      }),
    );
  });
  router.post("/calls/:id/messages", async (req, res) =>
    res.json(
      await service.message(req.user.id, uuid(req.params.id), {
        clientMessageId: uuid(req.body.clientMessageId),
        content: boundedText(req.body.content, 8000),
      }),
    ),
  );
  router.post("/calls/:id/end", async (req, res) =>
    res.json(await service.end(req.user.id, uuid(req.params.id))),
  );
  return router;
}
