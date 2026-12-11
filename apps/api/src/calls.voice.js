import { Router, json } from "express";
import { createHash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { callError, requireUuid } from "./call-errors.js";
import { toSpeechText } from "./speech.js";

export function callVoiceRoutes({
  store,
  service,
  agentUrl,
  token,
  fetchImpl = fetch,
}) {
  const router = Router();
  router.use(json({ limit: "2mb" }));
  router.use(
    rateLimit({
      windowMs: 60000,
      limit: 12,
      keyGenerator: (req) => req.user.id,
      standardHeaders: "draft-8",
      legacyHeaders: false,
    }),
  );
  const provider = async (path, body) => {
    if (!token) throw callError(503, "Voice is not configured.");
    const response = await fetchImpl(`${agentUrl}/voice/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(70000),
    });
    if (!response.ok)
      throw callError(
        502,
        "Voice is unavailable. You can continue using text.",
      );
    return response;
  };
  router.post("/calls/:id/voice", async (req, res) => {
    const id = req.params.id;
    if (!requireUuid(id) || !requireUuid(req.body.clientMessageId))
      throw callError(400, "Invalid voice request.");
    const access = await store.callAccess(req.user.id, id);
    if (
      access.participantRole !== "customer" ||
      access.current_handler_type !== "ai" ||
      access.ended_at
    )
      throw callError(409, "AI voice is paused.");
    const audio = req.body.audio;
    if (
      typeof audio !== "string" ||
      audio.length > 1500000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)
    )
      throw callError(400, "Send a short WAV utterance.");
    const hash = createHash("sha256").update(audio).digest("hex"),
      key = req.body.clientMessageId;
    const reservation = await store.reserveVoiceInput(
      id,
      req.user.id,
      key,
      hash,
    );
    if (reservation.audio_hash !== hash)
      throw callError(409, "This voice ID was already used.");
    if (reservation.status === "complete")
      return res.json({ transcript: reservation.transcript });
    if (!reservation.created)
      throw callError(
        409,
        "This utterance is already processing. Retry with a new recording if it failed.",
      );
    try {
      const { transcript } = await (
        await provider("transcribe", { audio, mimeType: "audio/wav" })
      ).json();
      if (
        typeof transcript !== "string" ||
        !transcript.trim() ||
        transcript.length > 2000
      )
        throw callError(422, "No clear speech was recognized. Try again.");
      const current = await store.callAccess(req.user.id, id);
      if (current.current_handler_type !== "ai" || current.ended_at)
        throw callError(409, "Control changed while transcribing.");
      service.emit(id, "voice:transcription:completed", {
        sessionId: id,
        requestId: key,
        transcript,
      });
      const result = await service.message(req.user.id, id, {
        clientMessageId: key,
        content: transcript,
        type: "voice",
      });
      await store.finishVoiceInput(id, req.user.id, key, transcript);
      res.json({ transcript, message: result.message });
    } catch (error) {
      await store.finishVoiceInput(id, req.user.id, key, null);
      throw error;
    }
  });
  router.get("/calls/:id/speech/:messageId", async (req, res) => {
    if (!requireUuid(req.params.id) || !requireUuid(req.params.messageId))
      throw callError(400, "Invalid speech request.");
    const access = await store.callAccess(req.user.id, req.params.id);
    if (access.ended_at || access.current_handler_type === "human")
      throw callError(409, "AI speech is paused.");
    const message = await store.callMessage(
      req.params.id,
      req.params.messageId,
    );
    if (
      !message ||
      !["ai", "system"].includes(message.senderType) ||
      message.audience !== "all" ||
      message.metadata.epoch !== access.control_epoch ||
      (access.current_handler_type !== "ai" &&
        message.metadata.kind !== "handoff_notice")
    )
      throw callError(409, "This speech response is no longer current.");
    const speechText =
      message.speechText ||
      message.metadata?.speechText ||
      toSpeechText(message.content) ||
      "Please check the chat for the full details.";
    const response = await provider("synthesize", { text: speechText }),
      buffer = Buffer.from(await response.arrayBuffer());
    const current = await store.callAccess(req.user.id, req.params.id);
    if (
      current.current_handler_type !== access.current_handler_type ||
      current.control_epoch !== access.control_epoch ||
      current.ended_at
    )
      throw callError(409, "Control changed while preparing speech.");
    if (buffer.length > 12 * 1024 * 1024)
      throw callError(502, "Speech is too long.");
    res
      .set({ "Content-Type": "audio/wav", "Cache-Control": "no-store" })
      .send(buffer);
  });
  return router;
}
