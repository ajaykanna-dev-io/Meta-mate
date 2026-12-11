import { Server } from "socket.io";
import { isOriginAllowed } from "./app.js";
import { boundedText, callError, requireUuid } from "./call-errors.js";

export function attachCallSockets(
  server,
  { app, store, webOrigin = process.env.WEB_ORIGIN || "http://localhost:5173" },
) {
  const allowedOrigins = [webOrigin, process.env.CORS_ORIGINS].filter(Boolean).join(",");
  const io = new Server(server, {
    cors: {
      origin: (origin, cb) => (!origin || isOriginAllowed(origin, allowedOrigins) ? cb(null, true) : cb(null, false)),
      credentials: true,
    },
    maxHttpBufferSize: 48000,
    allowRequest: (req, done) => done(null, isOriginAllowed(req.headers.origin, allowedOrigins)),
  });
  const service = app.locals.calls,
    auth = app.locals.auth,
    buckets = new Map();
  const broadcasts = new Map();
  service.setBroadcast((id, event, data) => {
    const task = (broadcasts.get(id) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        for (const socket of await io.in(`conversation:${id}`).fetchSockets()) {
          try {
            const user = await auth.authenticate(socket.request);
            if (!user) throw new Error();
            const access = await store.callAccess(user.id, id);
            if (
              event === "conversation:message" &&
              data.senderType === "ai" &&
              (access.current_handler_type !== "ai" ||
                data.metadata.epoch !== access.control_epoch)
            )
              continue;
            if (
              access.current_handler_type !== "ai" &&
              [
                "agent:thinking",
                "agent:explaining",
                "agent:response",
                "browser:navigating",
                "browser:page_updated",
                "browser:section_visible",
                "browser:action_failed",
                "browser:explored",
              ].includes(event)
            )
              continue;
            socket.emit(event, data);
          } catch {
            socket.leave(`conversation:${id}`);
          }
        }
      })
      .catch(() => {});
    broadcasts.set(id, task);
    task.finally(() => {
      if (broadcasts.get(id) === task) broadcasts.delete(id);
    });
  });
  service.setNotify((userId, event, data) =>
    io.to(`user:${userId}`).emit(event, data),
  );
  io.use(async (socket, next) => {
    try {
      const user = await auth.authenticate(socket.request);
      if (!user) return next(new Error("Please sign in."));
      socket.data.user = user;
      next();
    } catch {
      next(new Error("Authentication unavailable."));
    }
  });
  io.on("connection", (socket) => {
    socket.join(`user:${socket.data.user.id}`);
    socket.on("disconnect", () => {
      const userId = socket.data.user.id;
      const timer = setTimeout(async () => {
        try {
          if ((await io.in(`user:${userId}`).fetchSockets()).length) return;
          for (const item of await store.disconnectedHuman(userId)) {
            service.emit(item.id, "conversation:message", item.message);
            service.emit(item.id, "human:left", { userId });
          }
        } catch {
          /* Durable timeout cleanup handles a database outage. */
        }
      }, 30000);
      timer.unref();
    });
    function on(event, handler) {
      socket.on(event, async (data = {}, ack = () => {}) => {
        if (typeof ack !== "function") ack = () => {};
        try {
          const user = await auth.authenticate(socket.request);
          if (!user) {
            socket.disconnect(true);
            throw callError(401, "Your login expired.");
          }
          const now = Date.now(),
            key = user.id;
          let bucket = buckets.get(key);
          if (!bucket || bucket.until < now) {
            bucket = { until: now + 60000, count: 0 };
            buckets.set(key, bucket);
          }
          if (++bucket.count > 120) throw callError(429, "Please slow down.");
          if (!data || typeof data !== "object" || Array.isArray(data))
            throw callError(400, "Invalid event.");
          ack({ ok: true, data: await handler(user, data) });
        } catch (error) {
          ack({
            ok: false,
            error: error.safe ? error.message : "Unable to process this event.",
            code: error.code || "event_failed",
          });
        }
      });
    }
    const seenBrowserRequests = new Set();
    const convId = (data) => {
      const candidate = data.sessionId || data.conversationId || data.conversation_id;
      if (!requireUuid(candidate))
        throw callError(400, "Invalid conversation.");
      return candidate;
    };
    const id = convId;
    const handleJoin = async (user, data) => {
      const conversation = await store.callSnapshot(user.id, id(data));
      await socket.join(`conversation:${conversation.id}`);
      return {
        sessionId: conversation.id,
        conversation,
        sharedState: conversation.sharedState,
        ...(await store.callMessages(user.id, conversation.id)),
      };
    };
    on("conversation:join", handleJoin);
    on("demo:join", handleJoin);
    on("conversation:leave", async (user, data) => {
      const conversationId = id(data);
      await store.callAccess(user.id, conversationId);
      await socket.leave(`conversation:${conversationId}`);
      return {};
    });
    const handleMessage = (defaultType = "text") => async (user, data) => {
      const msgId = data.clientMessageId || data.requestId || data.request_id;
      if (!requireUuid(msgId))
        throw callError(400, "Invalid message ID.");
      return service.message(user.id, id(data), {
        clientMessageId: msgId,
        content: boundedText(data.content ?? data.transcript, 8000),
        type: data.type === "voice" || defaultType === "voice" ? "voice" : "text",
      });
    };
    on("conversation:message", handleMessage("text"));
    on("agent:message", handleMessage("text"));
    on("voice:transcript", handleMessage("voice"));
    on("browser:action:cancel", async (user, data) => {
      const conversationId = id(data);
      const actionId = boundedText(data.actionId || data.action_id || "", 120);
      return service.cancelBrowserAction(user.id, conversationId, actionId);
    });
    on("browser:request", async (user, data) => {
      const conversationId = id(data);
      const requestId = data.request_id || data.requestId;
      if (!requireUuid(requestId))
        throw callError(400, "Invalid request ID.");
      const dedupeKey = `${conversationId}:${requestId}`;
      if (seenBrowserRequests.has(dedupeKey)) {
        return { duplicate: true, request_id: requestId };
      }
      seenBrowserRequests.add(dedupeKey);
      if (seenBrowserRequests.size > 200) {
        const first = seenBrowserRequests.values().next().value;
        seenBrowserRequests.delete(first);
      }
      return service.navigateBrowser(user.id, conversationId, {
        targetSection: boundedText(data.target_section || data.targetSection || "overview", 120, false),
        customerQuestion: boundedText(data.customer_question || data.customerQuestion || "", 2000, false),
        intent: boundedText(data.intent || "NAVIGATE_TO_SECTION", 80, false),
        requestId,
      });
    });
    on("conversation:resume", async (user, data) => {
      const conversationId = id(data);
      const access = await store.callAccess(user.id, conversationId);
      if (access.current_handler_type !== "ai" && (access.participantRole === "human" || data.cancel === true)) {
        return service.resume(user.id, conversationId, data.cancel === true);
      }
      const conversation = await store.callSnapshot(user.id, conversationId);
      await socket.join(`conversation:${conversation.id}`);
      return {
        conversation,
        sharedState: conversation.sharedState,
        ...(await store.callMessages(user.id, conversation.id)),
      };
    });
    const handleHandoff = async (user, data) =>
      service.handoff(
        user.id,
        id(data),
        boundedText(data.reason || "Customer requested a teammate.", 2000),
      );
    on("conversation:handoff", handleHandoff);
    on("human:request", handleHandoff);
    on("human:message", async (user, data) => {
      const access = await store.callAccess(user.id, id(data));
      if (access.participantRole !== "human")
        throw callError(403, "Human control is required.");
      if (!requireUuid(data.clientMessageId))
        throw callError(400, "Invalid message ID.");
      return service.message(user.id, id(data), {
        clientMessageId: data.clientMessageId,
        content: boundedText(data.content, 8000),
      });
    });
    on("call:start", async (user, data) => {
      if (!requireUuid(data.agentId) || !requireUuid(data.clientRequestId))
        throw callError(400, "Invalid call request.");
      return service.start(user.id, {
        agentId: data.agentId,
        clientRequestId: data.clientRequestId,
      });
    });
    on("call:end", async (user, data) => service.end(user.id, id(data)));
    on("call:heartbeat", async (user, data) => {
      await store.heartbeatCall(user.id, id(data));
      return {};
    });
    on("human:availability", async (user, data) => {
      if (
        !requireUuid(data.organizationId) ||
        !["available", "away", "offline"].includes(data.status)
      )
        throw callError(400, "Invalid presence.");
      return store.supportPresence(user.id, data.organizationId, data.status);
    });
    on("ai:interrupt", async (user, data) => {
      await store.interruptCallAI(user.id, id(data));
      service.emit(data.conversationId, "ai:paused", {});
      return {};
    });
    on("ai:assist", async (user, data) =>
      service.assist(user.id, id(data), boundedText(data.question, 2000)),
    );
    on("handoff:cancel", async (user, data) =>
      service.resume(user.id, id(data), true),
    );
    on("handoff:request", async (user, data) =>
      service.handoff(
        user.id,
        id(data),
        boundedText(data.reason || "Customer requested a teammate.", 2000),
      ),
    );
    on("human:accept", async (user, data) => service.accept(user.id, id(data)));
    on("ai:resume", async (user, data) =>
      service.resume(user.id, id(data), data.cancel === true),
    );
    on("rtc:signal", async (user, data) => {
      const access = await store.callAccess(user.id, id(data));
      if (access.status !== "human_active")
        throw callError(409, "Human audio is not active.");
      const signal = data.signal;
      if (
        !signal ||
        !["offer", "answer", "candidate", "ready"].includes(signal.type) ||
        JSON.stringify(signal).length > 16000
      )
        throw callError(400, "Invalid media signal.");
      if (
        ["offer", "answer"].includes(signal.type) &&
        (typeof signal.sdp !== "string" || signal.sdp.length > 14000)
      )
        throw callError(400, "Invalid media description.");
      const peer =
        access.participantRole === "human"
          ? access.customer_id
          : access.current_handler_id;
      io.to(`user:${peer}`).emit("rtc:signal", {
        conversationId: access.id,
        userId: user.id,
        signal,
      });
      return {};
    });
    on("call:mute", async (user, data) => {
      await store.callAccess(user.id, id(data));
      socket
        .to(`conversation:${data.conversationId}`)
        .emit("call:mute", { userId: user.id, muted: data.muted === true });
      return {};
    });
  });
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets)
      if (bucket.until < now) buckets.delete(key);
  }, 60000);
  cleanup.unref();
  io.on("close", () => clearInterval(cleanup));
  return io;
}
