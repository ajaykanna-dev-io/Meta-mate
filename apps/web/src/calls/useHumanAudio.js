import { useEffect, useRef, useState } from "react";
import { request } from "../services/api";

export function useHumanAudio({
  socket,
  conversation,
  stream,
  remoteAudio,
  remoteVideo,
  onError,
}) {
  const [status, setStatus] = useState("idle"),
    peer = useRef(null);
  const currentStream = useRef(stream);
  currentStream.current = stream;
  useEffect(() => {
    const pc = peer.current;
    if (!pc || !stream) return;
    for (const kind of ["audio", "video"]) {
      const sender =
        pc.getSenders().find((item) => item.track?.kind === kind) ||
        pc.getTransceivers().find((item) => item.receiver.track.kind === kind)
          ?.sender;
      sender
        ?.replaceTrack(
          stream.getTracks().find((track) => track.kind === kind) || null,
        )
        .catch((error) => onError(error.message));
    }
  }, [stream]);
  useEffect(() => {
    if (!socket || conversation?.status !== "human_active") return;
    let stopped = false,
      pc,
      candidates = [],
      makingOffer = false,
      timer;
    const id = conversation.id,
      isCustomer = conversation.participantRole === "customer";
    async function send(signal) {
      const result = await socket
        .timeout(6000)
        .emitWithAck("rtc:signal", { conversationId: id, signal });
      if (!result.ok) throw new Error(result.error);
    }
    async function offer() {
      if (
        !isCustomer ||
        makingOffer ||
        pc.signalingState !== "stable" ||
        pc.connectionState === "connected"
      )
        return;
      makingOffer = true;
      try {
        await pc.setLocalDescription(await pc.createOffer());
        await send({ type: "offer", sdp: pc.localDescription.sdp });
      } finally {
        makingOffer = false;
      }
    }
    async function signal(event) {
      if (stopped || event.conversationId !== id || !pc) return;
      try {
        const data = event.signal;
        if (data.type === "ready") {
          await offer();
          return;
        }
        if (data.type === "candidate") {
          if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
          else candidates.push(data.candidate);
          return;
        }
        if (data.type === "offer") {
          await pc.setRemoteDescription({ type: "offer", sdp: data.sdp });
          const active = currentStream.current;
          for (const transceiver of pc.getTransceivers()) {
            transceiver.direction = "sendrecv";
            if (active) transceiver.sender.setStreams(active);
            const track = active
              ?.getTracks()
              .find((t) => t.kind === transceiver.receiver.track.kind) || null;
            await transceiver.sender.replaceTrack(track);
          }
          for (const item of candidates) await pc.addIceCandidate(item);
          candidates = [];
          await pc.setLocalDescription(await pc.createAnswer());
          await send({ type: "answer", sdp: pc.localDescription.sdp });
        } else if (
          data.type === "answer" &&
          pc.signalingState === "have-local-offer"
        ) {
          await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
          for (const item of candidates) await pc.addIceCandidate(item);
          candidates = [];
        }
      } catch (error) {
        if (!stopped) onError(error.message);
      }
    }
    request(`/calls/${id}/media`)
      .then((config) => {
        if (stopped) return;
        pc = new RTCPeerConnection({ iceServers: config.iceServers });
        peer.current = pc;
        const active = currentStream.current;
        if (isCustomer)
          for (const kind of ["audio", "video"]) {
            const transceiver = pc.addTransceiver(kind, {
              direction: "sendrecv",
              ...(active ? { streams: [active] } : {}),
            });
            const track = active?.getTracks().find((item) => item.kind === kind);
            if (track)
              transceiver.sender
                .replaceTrack(track)
                .catch((error) => onError(error.message));
          }
        pc.ontrack = (event) => {
          if (remoteVideo?.current)
            remoteVideo.current.srcObject = event.streams[0];
          if (remoteAudio.current) {
            remoteAudio.current.srcObject = event.streams[0];
            remoteAudio.current
              .play()
              .catch(() =>
                onError("Press Enable audio to hear your teammate."),
              );
          }
        };
        pc.onicecandidate = (event) => {
          if (event.candidate)
            send({
              type: "candidate",
              candidate: event.candidate.toJSON(),
            }).catch(() => {});
        };
        pc.onconnectionstatechange = () => setStatus(pc.connectionState);
        socket.on("rtc:signal", signal);
        setStatus("connecting");
        send({ type: "ready" }).catch(() => {});
        timer = setInterval(() => {
          if (pc.connectionState !== "connected")
            send({ type: "ready" }).catch(() => {});
        }, 3000);
        if (!config.relayConfigured)
          onError(
            "Human audio uses a direct connection. A TURN service is needed for networks that block it.",
          );
      })
      .catch((error) => onError(error.message));
    return () => {
      stopped = true;
      clearInterval(timer);
      socket.off("rtc:signal", signal);
      pc?.close();
      peer.current = null;
      if (remoteAudio.current) remoteAudio.current.srcObject = null;
      if (remoteVideo?.current) remoteVideo.current.srcObject = null;
      setStatus("idle");
    };
  }, [socket, conversation?.id, conversation?.status]);
  return status;
}
