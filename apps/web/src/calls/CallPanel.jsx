import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { API_BASE_URL, request } from "../services/api";
import BrowserDemo from "../BrowserDemo";
import { microphone, captureUtterance } from "./audio";
import { useHumanAudio } from "./useHumanAudio";
import CallVideo from "./CallVideo";
import { toSpeechText } from "./speech";

export default function CallPanel({ initial, user, onClose }) {
  const [conversation, setConversation] = useState(initial),
    [demoSession, setDemoSession] = useState({
      id: initial.demoSessionId,
      status: "prepared",
    }),
    [messages, setMessages] = useState([]),
    [hasOlder, setHasOlder] = useState(false),
    [socket, setSocket] = useState(null),
    [connected, setConnected] = useState(false),
    [text, setText] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [thinking, setThinking] = useState(false),
    [speaking, setSpeaking] = useState(false),
    [speakers, setSpeakers] = useState(true),
    [stream, setStream] = useState(null),
    [muted, setMuted] = useState(false),
    [cameraOn, setCameraOn] = useState(false),
    [recording, setRecording] = useState(false),
    [contact, setContact] = useState(""),
    [frame, setFrame] = useState(null),
    [browserRun, setBrowserRun] = useState(null),
    [analytics, setAnalytics] = useState(null),
    [satisfactionChoice, setSatisfactionChoice] = useState(null),
    [menuOpen, setMenuOpen] = useState(false),
    [liveExplore, setLiveExplore] = useState(null),
    [agentActivity, setAgentActivity] = useState({
      stage: "idle",
      label: "Ready for your question",
      intent: null,
    }),
    [browserSync, setBrowserSync] = useState({
      url: initial.sharedState?.current_page_url || initial.product?.url || "",
      title: initial.sharedState?.current_page_title || initial.product?.name || "",
      section: initial.sharedState?.current_section || "overview",
      screenshot: initial.sharedState?.last_screenshot || null,
      loading: false,
      error: "",
    }),
    [reportOpen, setReportOpen] = useState(false),
    [showTranscript, setShowTranscript] = useState(
      initial.participantRole !== "customer",
    ),
    [voiceListening, setVoiceListening] = useState(
      initial.participantRole === "customer",
    ),
    [voiceState, setVoiceState] = useState("IDLE");
  const current = useRef(conversation),
    audio = useRef(null),
    remote = useRef(null),
    remoteVideo = useRef(null),
    playback = useRef(null),
    recordStop = useRef(null),
    recordTimer = useRef(null),
    media = useRef(null),
    mounted = useRef(true),
    spoken = useRef(new Set()),
    speaker = useRef(speakers),
    speechAbort = useRef(null),
    speakingRef = useRef(false),
    thinkingRef = useRef(false),
    handsFreeRecRef = useRef(null),
    socketRef = useRef(null),
    ackSpokenForRef = useRef(new Set()),
    latestRequestIdRef = useRef(null);
  const speechUrl = useRef(null),
    recognitionRef = useRef(null),
    fallbackTranscript = useRef("");
  current.current = conversation;
  speaker.current = speakers;
  speakingRef.current = speaking;
  thinkingRef.current = thinking;
  socketRef.current = socket;
  const customer = conversation.participantRole === "customer",
    ended = !!conversation.endedAt;
  const fail = useCallback((message) => setError(message), []);
  const rtcStatus = useHumanAudio({
    socket,
    conversation,
    stream,
    remoteAudio: remote,
    remoteVideo,
    onError: fail,
  });
  function stopSpeech() {
    speechAbort.current?.abort();
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    if (playback.current) {
      playback.current.onended = null;
      playback.current.pause();
      playback.current = null;
    }
    if (speechUrl.current) {
      URL.revokeObjectURL(speechUrl.current);
      speechUrl.current = null;
    }
    setSpeaking(false);
  }
  async function refresh() {
    try {
      const data = await request(`/calls/${initial.id}`);
      if (mounted.current) setConversation(data.conversation);
    } catch (err) {
      if (mounted.current) setError(err.message);
    }
  }
  function add(message) {
    setMessages((items) =>
      [...items.filter((item) => item.id !== message.id), message].sort(
        (a, b) => a.sequence - b.sequence,
      ),
    );
  }
  async function loadOlder() {
    try {
      const data = await request(
        `/calls/${initial.id}/messages?before=${messages[0].sequence}`,
      );
      setMessages((items) =>
        [
          ...new Map(
            [...data.messages, ...items].map((item) => [item.id, item]),
          ).values(),
        ].sort((a, b) => a.sequence - b.sequence),
      );
      setHasOlder(data.hasMore);
    } catch (err) {
      setError(err.message);
    }
  }
  async function resumeBrowser() {
    if (current.current.handler.type === "ai" && !current.current.endedAt)
      await request(`/calls/${initial.id}/browser/resume`, {
        method: "POST",
        body: "{}",
      }).catch(() => {});
  }
  async function speak(message) {
    if (!customer || !speaker.current || spoken.current.has(message.id)) return;
    spoken.current.add(message.id);
    stopSpeech();
    setSpeaking(true);
    const abort = new AbortController();
    speechAbort.current = abort;
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/calls/${initial.id}/speech/${message.id}`,
        { credentials: "include", signal: abort.signal },
      );
      if (!response.ok) {
        if (response.status === 409) {
          setSpeaking(false);
          return;
        }
        // Fallback to browser SpeechSynthesis when server TTS is unavailable/rate-limited
        const cleanSpeech = message.speechText || toSpeechText(message.content);
        if (
          typeof window !== "undefined" &&
          window.speechSynthesis &&
          cleanSpeech
        ) {
          const utterance = new SpeechSynthesisUtterance(cleanSpeech);
          utterance.onend = () => {
            setSpeaking(false);
            resumeBrowser();
          };
          utterance.onerror = () => {
            setSpeaking(false);
            resumeBrowser();
          };
          setSpeaking(true);
          window.speechSynthesis.speak(utterance);
        } else {
          setSpeaking(false);
          resumeBrowser();
        }
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      if (abort.signal.aborted) {
        URL.revokeObjectURL(url);
        setSpeaking(false);
        return;
      }
      const player = new Audio(url);
      speechUrl.current = url;
      playback.current = player;
      player.onended = () => {
        URL.revokeObjectURL(url);
        speechUrl.current = null;
        playback.current = null;
        setSpeaking(false);
        resumeBrowser();
      };
      player.onerror = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      await player.play();
      setSpeaking(true);
    } catch (err) {
      setSpeaking(false);
      if (err.name !== "AbortError") {
        setError(err.message);
        resumeBrowser();
      }
    }
  }
  useEffect(() => {
    if (customer)
      request(`/sessions/${initial.demoSessionId}`)
        .then((data) => {
          if (mounted.current) setDemoSession(data.session);
        })
        .catch(() => {});
    mounted.current = true;
    const connection = io(API_BASE_URL, { withCredentials: true });
    setSocket(connection);
    const join = () => {
      setConnected(true);
      connection
        .timeout(6000)
        .emitWithAck("conversation:join", { conversationId: initial.id })
        .then((result) => {
          if (!result.ok) throw new Error(result.error);
          setConversation(result.data.conversation);
          setMessages(result.data.messages);
          setHasOlder(result.data.hasMore);
          const shared = result.data.sharedState || result.data.conversation?.sharedState;
          if (shared) {
            setBrowserSync((prev) => ({
              ...prev,
              url: shared.current_page_url || prev.url,
              title: shared.current_page_title || prev.title,
              section: shared.current_section || prev.section,
              screenshot: shared.last_screenshot || prev.screenshot,
              loading: false,
            }));
          }
          if (
            result.data.conversation.participantRole === "customer" &&
            result.data.conversation.controlEpoch === 0
          )
            request(`/calls/${initial.id}/begin`, {
              method: "POST",
              body: "{}",
            }).catch((err) => setError(err.message));
        })
        .catch((err) => setError(err.message));
    };
    connection.on("connect", join);
    connection.on("disconnect", () => {
      setConnected(false);
      stopSpeech();
    });
    connection.on("connect_error", () =>
      setError("Call connection unavailable. Retrying the same conversation."),
    );
    connection.on("conversation:message", (message) => {
      add(message);
      const isSpeakable =
        (message.senderType === "ai" &&
          message.metadata?.kind !== "browser_narration") ||
        message.metadata?.kind === "handoff_notice";
      if (isSpeakable) {
        if (speaker.current) speak(message);
        else resumeBrowser();
      }
    });
    connection.on("ai:thinking", (data) => setThinking(data.thinking));
    connection.on("agent:status", (data) => {
      if (data?.status) setVoiceState(data.status);
    });
    connection.on("browser:status", (data) => {
      if (data?.status === "running") {
        setVoiceState("BROWSER_EXECUTING");
        setBrowserSync((prev) => ({ ...prev, loading: true, error: "" }));
      } else if (data?.status === "completed") {
        setBrowserSync((prev) => ({
          ...prev,
          loading: false,
          url: data.currentUrl || prev.url,
          title: data.pageTitle || prev.title,
        }));
      } else if (data?.status === "failed" || data?.status === "cancelled") {
        setBrowserSync((prev) => ({
          ...prev,
          loading: false,
          error: data.error || prev.error,
        }));
      }
    });
    connection.on("voice:transcription:completed", (data) => {
      if (data?.requestId) latestRequestIdRef.current = data.requestId;
      setVoiceState("THINKING");
    });
    connection.on("human:escalation:requested", () => {
      stopSpeech();
      setVoiceState("WAITING_FOR_HUMAN");
    });
    connection.on("session:error", (data) => {
      setVoiceState("ERROR");
      if (data?.message) setError(data.message);
    });
    connection.on("agent:thinking", (data) => {
      setThinking(Boolean(data?.thinking));
      if (data?.thinking) {
        setAgentActivity({
          stage: "understanding",
          label: "Understanding customer question…",
          intent: data.intent || null,
        });
      }
    });
    connection.on("browser:navigating", (data) => {
      setBrowserSync((prev) => ({
        ...prev,
        loading: true,
        error: "",
        section: data?.target_section || prev.section,
      }));
      setAgentActivity({
        stage: "navigating",
        label: `Navigating browser to ${data?.target_section || "product"}…`,
        intent: data?.intent || null,
      });
    });
    connection.on("browser:page_updated", (data) => {
      setBrowserSync((prev) => ({
        ...prev,
        url: data?.current_url || prev.url,
        title: data?.page_title || prev.title,
        section: data?.visible_section || prev.section,
        screenshot: data?.screenshot || prev.screenshot,
        loading: false,
        error: "",
      }));
      if (data?.screenshot) {
        setLiveExplore({
          url: data.current_url,
          title: data.page_title,
          section: data.visible_section,
          screenshot: data.screenshot,
        });
      }
    });
    connection.on("browser:section_visible", (data) => {
      setBrowserSync((prev) => ({
        ...prev,
        url: data?.current_url || prev.url,
        title: data?.page_title || prev.title,
        section: data?.visible_section || prev.section,
        loading: false,
      }));
      setAgentActivity((prev) => ({
        ...prev,
        stage: "reading",
        label: `Reading ${data?.visible_section || "product"} information…`,
      }));
    });
    connection.on("browser:action_failed", (data) => {
      setBrowserSync((prev) => ({
        ...prev,
        loading: false,
        error: data?.error || "Could not verify that section in the browser.",
      }));
      setAgentActivity((prev) => ({
        ...prev,
        stage: "browser_failed",
        label: "Browser navigation could not be verified",
      }));
    });
    connection.on("agent:explaining", (data) => {
      setAgentActivity({
        stage: "explaining",
        label: `Explaining ${data?.target_section || "product"} information…`,
        intent: data?.intent || null,
      });
    });
    connection.on("agent:response", (data) => {
      setThinking(false);
      setAgentActivity({
        stage: "idle",
        label: "Ready for your question",
        intent: data?.intent || null,
      });
    });
    connection.on("agent:handoff", () => {
      setThinking(false);
      setBrowserSync((prev) => ({ ...prev, loading: false }));
      setAgentActivity({
        stage: "handoff",
        label: "Handed off to human teammate",
        intent: "HUMAN_HANDOFF",
      });
    });
    connection.on("agent:error", (data) => {
      setThinking(false);
      setBrowserSync((prev) => ({ ...prev, loading: false }));
      setAgentActivity({
        stage: "error",
        label: data?.error || "Unable to process request",
        intent: null,
      });
    });
    connection.on("ai:assist", (message) => add(message));
    connection.on("browser:explored", (data) => {
      if (data?.screenshot) setLiveExplore(data);
    });
    for (const event of [
      "handoff:waiting",
      "human:joined",
      "human:left",
      "ai:resumed",
      "call:ended",
    ])
      connection.on(event, (payload) => {
        if (event !== "handoff:waiting") stopSpeech();
        if (event === "call:ended" && payload?.analytics) {
          setAnalytics(payload.analytics);
        }
        setThinking(false);
        refresh();
      });
    connection.on("ai:paused", () => stopSpeech());
    const timer = setInterval(() => {
      refresh();
      request(`/calls/${initial.id}/messages`)
        .then((data) => {
          if (mounted.current)
            setMessages((items) =>
              [
                ...new Map(
                  [...items, ...data.messages].map((item) => [item.id, item]),
                ).values(),
              ].sort((a, b) => a.sequence - b.sequence),
            );
        })
        .catch(() => {});
    }, 4000);
    const heartbeat = setInterval(
      () =>
        connection
          .timeout(6000)
          .emitWithAck("call:heartbeat", { conversationId: initial.id })
          .catch(() => {}),
      20000,
    );
    return () => {
      mounted.current = false;
      clearInterval(timer);
      clearInterval(heartbeat);
      clearTimeout(recordTimer.current);
      recordStop.current?.().catch(() => {});
      stopSpeech();
      connection.disconnect();
      media.current?.getTracks().forEach((track) => track.stop());
    };
  }, [initial.id]);
  useEffect(() => {
    if (speaking) setVoiceState("SPEAKING");
  }, [speaking]);
  useEffect(() => {
    if (["human", "none"].includes(conversation.handler.type)) {
      stopSpeech();
      if (conversation.handler.type === "paused") setVoiceState("WAITING_FOR_HUMAN");
    }
  }, [conversation.handler.type]);
  useEffect(() => {
    if (conversation.status === "human_active" && !ended && !media.current) {
      enableAudio().catch(() => {});
    }
  }, [conversation.status, ended]);

  useEffect(() => {
    if (
      !customer ||
      ended ||
      conversation.handler.type !== "ai" ||
      !voiceListening
    ) {
      try {
        handsFreeRecRef.current?.stop();
      } catch {}
      handsFreeRecRef.current = null;
      return;
    }

    let cancelled = false;
    let restartTimer = null;
    let recRunning = false;

    const SpeechRec =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";

    const startRec = () => {
      if (
        cancelled ||
        recRunning ||
        !mounted.current ||
        current.current.handler.type !== "ai" ||
        current.current.endedAt
      ) {
        return;
      }
      try {
        rec.start();
        recRunning = true;
        handsFreeRecRef.current = rec;
      } catch {
        recRunning = false;
      }
    };

    const scheduleRestart = (delayMs = 250) => {
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (!cancelled) startRec();
      }, delayMs);
    };

    const triggerBargeIn = () => {
      if (cancelled) return;
      if (speakingRef.current || thinkingRef.current) {
        stopSpeech();
        setThinking(false);
        setVoiceState("LISTENING");
        const s = socketRef.current;
        if (s?.connected) {
          s.timeout(4000)
            .emitWithAck("ai:interrupt", { conversationId: initial.id })
            .catch(() => {});
        } else {
          request(`/calls/${initial.id}/interrupt`, {
            method: "POST",
            body: "{}",
          }).catch(() => {});
        }
      }
    };

    // Automatically enable mic & audio as soon as the call starts, then ensure recognition is running
    getMic()
      .then((s) => {
        if (cancelled) return;
        s.getAudioTracks().forEach((t) => (t.enabled = true));
        setMuted(false);
        startRec();
      })
      .catch(() => {});

    rec.onstart = () => {
      recRunning = true;
      if (!cancelled) setVoiceState("LISTENING");
    };
    rec.onsoundstart = triggerBargeIn;
    rec.onspeechstart = triggerBargeIn;
    rec.onresult = (event) => {
      if (cancelled) return;
      let finalChunk = "";
      let hasInterim = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const t = res[0]?.transcript?.trim() || "";
        if (!t) continue;
        if (res.isFinal) finalChunk += t + " ";
        else hasInterim = true;
      }
      // Barge-in: if customer starts speaking while AI is speaking or thinking, stop AI immediately
      if (hasInterim || finalChunk) {
        triggerBargeIn();
      }
      const spokenQuestion = finalChunk.trim();
      if (spokenQuestion.length >= 2) {
        stopSpeech();
        const clientMessageId = crypto.randomUUID();
        const s = socketRef.current;
        if (s?.connected) {
          s.timeout(8000)
            .emitWithAck("conversation:message", {
              conversationId: initial.id,
              clientMessageId,
              request_id: clientMessageId,
              content: spokenQuestion,
              type: "voice",
            })
            .then((res) => {
              if (res?.ok && res.data?.message) add(res.data.message);
            })
            .catch(() => {});
        } else {
          request(`/calls/${initial.id}/messages`, {
            method: "POST",
            body: JSON.stringify({
              clientMessageId,
              content: spokenQuestion,
              type: "voice",
            }),
          })
            .then((res) => {
              if (res?.message) add(res.message);
            })
            .catch(() => {});
        }
      }
    };
    rec.onend = () => {
      recRunning = false;
      if (!cancelled && mounted.current && current.current.handler.type === "ai" && !current.current.endedAt) {
        scheduleRestart(250);
      }
    };
    rec.onerror = (event) => {
      recRunning = false;
      if (event?.error === "not-allowed" || event?.error === "service-not-allowed") {
        return;
      }
      if (!cancelled && mounted.current && current.current.handler.type === "ai" && !current.current.endedAt) {
        scheduleRestart(400);
      }
    };
    startRec();

    return () => {
      cancelled = true;
      clearTimeout(restartTimer);
      try {
        rec.onend = null;
        rec.onerror = null;
        rec.stop();
      } catch {}
      handsFreeRecRef.current = null;
    };
  }, [customer, ended, conversation.handler.type, voiceListening, initial.id]);
  useEffect(() => {
    if (!ended) return;
    stopSpeech();
    clearTimeout(recordTimer.current);
    const finish = recordStop.current;
    recordStop.current = null;
    finish?.().catch(() => {});
    setRecording(false);
    media.current?.getTracks().forEach((track) => track.stop());
    media.current = null;
    setStream(null);
    setCameraOn(false);
    request(`/calls/${initial.id}/analytics`)
      .then((data) => {
        if (mounted.current && data.analytics) setAnalytics(data.analytics);
      })
      .catch(() => {});
  }, [ended, initial.id]);
  useEffect(() => {
    if (!customer) {
      const loadBrowser = () =>
        request(`/calls/${initial.id}/browser`)
          .then((data) => {
            const latest = data.runs[0] || null;
            setBrowserRun(latest);
            setFrame(latest?.report?.frame || null);
          })
          .catch(() => {});
      loadBrowser();
      const timer = setInterval(loadBrowser, 2000);
      return () => clearInterval(timer);
    }
  }, [initial.id, customer]);
  async function getMic() {
    if (media.current) return media.current;
    const value = await microphone();
    media.current = value;
    setStream(value);
    return value;
  }
  async function toggleCamera() {
    try {
      const value = await getMic();
      if (cameraOn) {
        value.getVideoTracks().forEach((track) => {
          track.stop();
          value.removeTrack(track);
        });
        setCameraOn(false);
      } else {
        const camera = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 360 } },
          audio: false,
        });
        camera.getVideoTracks().forEach((track) => value.addTrack(track));
        setCameraOn(true);
      }
      const combined = new MediaStream(value.getTracks());
      media.current = combined;
      setStream(combined);
    } catch (err) {
      setError(`Camera could not start: ${err.message}`);
    }
  }
  async function run(path, body = {}) {
    setBusy(true);
    setError("");
    try {
      const data = await request(`/calls/${initial.id}/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (data.conversation) setConversation(data.conversation);
      return data;
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function send(event) {
    event.preventDefault();
    if (!text.trim()) return;
    stopSpeech();
    const content = text;
    const clientMessageId = crypto.randomUUID();
    setText("");
    if (socket?.connected) {
      setBusy(true);
      setError("");
      try {
        const res = await socket.timeout(8000).emitWithAck("conversation:message", {
          conversationId: initial.id,
          clientMessageId,
          request_id: clientMessageId,
          content,
        });
        if (!res?.ok) throw new Error(res?.error || "Failed to send message.");
        if (res.data?.message) add(res.data.message);
        return;
      } catch (err) {
        setError(err.message);
        setText(content);
        return;
      } finally {
        setBusy(false);
      }
    }
    const result = await run("messages", {
      clientMessageId,
      content,
    });
    if (result?.message) add(result.message);
    else setText(content);
  }
  async function toggleRecord() {
    if (recordStop.current) {
      const stop = recordStop.current;
      recordStop.current = null;
      clearTimeout(recordTimer.current);
      try {
        recognitionRef.current?.stop();
      } catch {}
      setRecording(false);
      setBusy(true);
      try {
        const audioData = await stop();
        const data = await request(`/calls/${initial.id}/voice`, {
          method: "POST",
          body: JSON.stringify({
            clientMessageId: crypto.randomUUID(),
            audio: audioData,
          }),
          timeoutMs: 80000,
        });
        if (data.message) add(data.message);
      } catch (err) {
        const fallback = fallbackTranscript.current.trim();
        if (fallback) {
          const msgRes = await run("messages", {
            clientMessageId: crypto.randomUUID(),
            content: fallback,
          });
          if (msgRes?.message) add(msgRes.message);
        } else {
          setError(err.message || "Voice is unavailable. You can continue using text.");
        }
      } finally {
        fallbackTranscript.current = "";
        recognitionRef.current = null;
        setBusy(false);
      }
      return;
    }
    try {
      stopSpeech();
      await run("interrupt");
      fallbackTranscript.current = "";
      const SpeechRec =
        typeof window !== "undefined" &&
        (window.SpeechRecognition || window.webkitSpeechRecognition);
      if (SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = "en-US";
          rec.onresult = (event) => {
            let textOut = "";
            for (let i = 0; i < event.results.length; i++) {
              textOut += event.results[i][0].transcript + " ";
            }
            fallbackTranscript.current = textOut.trim();
          };
          rec.onerror = () => {};
          rec.start();
          recognitionRef.current = rec;
        } catch {}
      }
      const value = await getMic();
      recordStop.current = await captureUtterance(value);
      setRecording(true);
      recordTimer.current = setTimeout(() => toggleRecord(), 15000);
    } catch (err) {
      setError(err.message);
    }
  }
  async function enableAudio() {
    try {
      const value = await getMic();
      value.getAudioTracks().forEach((track) => (track.enabled = true));
      setMuted(false);
      remote.current?.play().catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  }
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-3"
      aria-label="Live call"
    >
      <div className="shrink-0 rounded-3xl border border-white/10 bg-[#0d1f14]/90 px-5 py-3 text-white shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#d8f25a] text-xl font-bold text-[#0e2216]">
              S
            </span>
            <div>
              <h1 className="font-serif text-lg! font-semibold text-white!">
                Sparky
              </h1>
              <p className="text-xs text-[#9cb9a7]">
                {conversation.product.name} ·{" "}
                {connected ? "Connected" : "Reconnecting"} ·{" "}
                {conversation.status.replaceAll("_", " ")}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <p className="text-xs text-[#d8f25a]" role="status">
              {ended
                ? "Call ended"
                : conversation.handler.type === "human"
                  ? `Teammate connected · audio ${rtcStatus}`
                  : recording
                    ? "Listening…"
                    : speaking
                      ? "Speaking… (speak to interrupt)"
                      : thinking
                        ? "Thinking…"
                        : voiceListening && customer
                          ? "Listening (hands-free)…"
                          : conversation.handler.type === "paused"
                            ? "AI paused · waiting for a teammate"
                            : "Ready for your question"}
            </p>
            {customer && (
              <button
                type="button"
                className="rounded-full border border-white/20 bg-white/5 px-3.5 py-1.5 text-xs text-white hover:border-[#d8f25a] hover:text-[#d8f25a]"
                onClick={() => setShowTranscript((v) => !v)}
              >
                {showTranscript ? "Hide transcript" : "Transcript"}
              </button>
            )}
            <button
              className="rounded-full border border-white/20 bg-white/5 px-3.5 py-1.5 text-xs text-white hover:border-[#d8f25a] hover:text-[#d8f25a]"
              onClick={onClose}
            >
              Back to dashboard
            </button>
          </div>
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="shrink-0 rounded-2xl border border-amber-400/30 bg-amber-500/15 px-4 py-3 text-sm text-amber-100"
        >
          {error}
          <button className="ml-3 underline" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      <div
        className={`grid min-h-0 flex-1 grid-cols-1 gap-4 ${
          showTranscript ? "xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]" : ""
        }`}
      >
        <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg xl:order-2">
          <div className="relative mb-3 flex shrink-0 items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white">
              {customer ? "Your product walkthrough" : "Live browser context"}
            </h2>
            {ended && analytics && (
              <button
                type="button"
                aria-label="Demo analytics report"
                title="Demo analytics report"
                onClick={() => setReportOpen((open) => !open)}
                className={`group relative flex h-9 w-9 items-center justify-center rounded-full border transition ${
                  reportOpen
                    ? "border-emerald-700 bg-emerald-700 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                }`}
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="16" y1="13" x2="8" y2="13" />
                  <line x1="16" y1="17" x2="8" y2="17" />
                  <line x1="10" y1="9" x2="8" y2="9" />
                </svg>
                <span className="pointer-events-none absolute -bottom-8 right-0 z-30 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                  Demo analytics report
                </span>
              </button>
            )}
            {!ended && (
              <div className="relative flex items-center gap-2">
                <div
                  className="flex flex-wrap items-center gap-1.5 rounded-full border border-white/15 bg-[#0d1f14] px-2.5 py-1.5 shadow-md"
                  role="toolbar"
                  aria-label="Call controls"
                >
                    {customer && conversation.handler.type === "ai" && (
                      <button
                        type="button"
                        aria-label={voiceListening ? "Mute hands-free mic" : "Enable hands-free mic"}
                        title={voiceListening ? "Mute hands-free mic" : "Enable hands-free mic"}
                        disabled={busy}
                        onClick={() => setVoiceListening((v) => !v)}
                        className={`group relative flex h-9 w-9 items-center justify-center rounded-full border transition ${
                          voiceListening
                            ? "border-[#d8f25a] bg-[#d8f25a] text-[#0e2216]"
                            : "border-slate-300 bg-white text-slate-700 hover:border-emerald-600"
                        }`}
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                          <line x1="12" y1="19" x2="12" y2="23" />
                          <line x1="8" y1="23" x2="16" y2="23" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          {recording ? "Send recording" : "Speak to AI"}
                        </span>
                      </button>
                    )}
                    {conversation.status === "human_active" && (
                      <>
                        <button
                          type="button"
                          aria-label="Enable audio"
                          title="Enable audio"
                          onClick={enableAudio}
                          className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                            <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                          </svg>
                          <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                            Enable audio
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                          title={muted ? "Unmute microphone" : "Mute microphone"}
                          onClick={() => {
                            const next = !muted;
                            media.current
                              ?.getAudioTracks()
                              .forEach((track) => (track.enabled = !next));
                            setMuted(next);
                          }}
                          className={`group relative flex h-9 w-9 items-center justify-center rounded-full border transition ${
                            muted
                              ? "border-amber-500 bg-amber-50 text-amber-800"
                              : "border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                          }`}
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                            {muted && <line x1="1" y1="1" x2="23" y2="23" />}
                          </svg>
                          <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                            {muted ? "Unmute microphone" : "Mute microphone"}
                          </span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={speakers ? "Mute speaker" : "Enable speaker"}
                      title={speakers ? "Mute speaker" : "Enable speaker"}
                      onClick={() => {
                        setSpeakers(!speakers);
                        if (speakers) {
                          stopSpeech();
                          resumeBrowser();
                        }
                        if (remote.current) remote.current.muted = speakers;
                      }}
                      className={`group relative flex h-9 w-9 items-center justify-center rounded-full border transition ${
                        !speakers
                          ? "border-amber-500 bg-amber-50 text-amber-800"
                          : "border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                      }`}
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                        {speakers ? (
                          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                        ) : (
                          <>
                            <line x1="23" y1="9" x2="17" y2="15" />
                            <line x1="17" y1="9" x2="23" y2="15" />
                          </>
                        )}
                      </svg>
                      <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                        {speakers ? "Mute speaker" : "Enable speaker"}
                      </span>
                    </button>
                    {customer && conversation.handler.type === "ai" && (
                      <button
                        type="button"
                        aria-label="Continue walkthrough"
                        title="Continue walkthrough"
                        onClick={resumeBrowser}
                        className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <polygon points="5 3 19 12 5 21 5 3" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          Continue walkthrough
                        </span>
                      </button>
                    )}
                    {!customer && conversation.status === "human_active" && (
                      <button
                        type="button"
                        aria-label="Ask AI privately"
                        title="Ask AI privately"
                        disabled={busy || !text.trim()}
                        onClick={() =>
                          run("assist", { question: text }).then((data) => {
                            if (data?.message) {
                              add(data.message);
                              setText("");
                            }
                          })
                        }
                        className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700 disabled:opacity-40"
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M12 2a7 7 0 0 0-7 7c0 2.38 1.19 4.47 3 5.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26c1.81-1.27 3-3.36 3-5.74a7 7 0 0 0-7-7z" />
                          <path d="M9 21h6" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          Ask AI privately
                        </span>
                      </button>
                    )}
                    {customer && conversation.handler.type === "ai" && (
                      <button
                        type="button"
                        aria-label="Request a human"
                        title="Request a human"
                        disabled={busy}
                        onClick={() =>
                          run("handoff", {
                            reason: "Customer requested a teammate.",
                          })
                        }
                        className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-700"
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                          <circle cx="8.5" cy="7" r="4" />
                          <line x1="20" y1="8" x2="20" y2="14" />
                          <line x1="23" y1="11" x2="17" y2="11" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          Request a human
                        </span>
                      </button>
                    )}
                    {!customer && conversation.status === "human_active" && (
                      <button
                        type="button"
                        aria-label="Return to AI"
                        title="Return to AI"
                        disabled={busy}
                        onClick={() =>
                          run("resume").then((data) => {
                            if (data) onClose();
                          })
                        }
                        className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800"
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="1 4 1 10 7 10" />
                          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          Return to AI
                        </span>
                      </button>
                    )}
                    {!customer && conversation.status === "human_active" && (
                      <button
                        type="button"
                        aria-label="Resolve & end call"
                        title="Resolve & end call"
                        disabled={busy}
                        onClick={() => {
                          stopSpeech();
                          run("resolve").then((result) => {
                            if (result?.analytics) setAnalytics(result.analytics);
                            if (result) onClose();
                          });
                        }}
                        className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800"
                      >
                        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                          Resolve &amp; end call
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="End call"
                      title="End call"
                      disabled={busy}
                      onClick={() => {
                        stopSpeech();
                        run("end").then((data) => {
                          if (data?.analytics) setAnalytics(data.analytics);
                        });
                      }}
                      className="group relative flex h-9 w-9 items-center justify-center rounded-full border border-red-200 bg-red-50 text-red-700 hover:bg-red-600 hover:text-white"
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
                        <line x1="23" y1="1" x2="1" y2="23" />
                      </svg>
                      <span className="pointer-events-none absolute -bottom-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100">
                        End call
                      </span>
                    </button>
                  </div>
              </div>
            )}
          </div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-[#0d1f14] px-4 py-2.5 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  browserSync.loading || thinking
                    ? "animate-pulse bg-[#d8f25a]"
                    : browserSync.error
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                }`}
              />
              <span className="truncate font-medium text-[#e8f3ec]">
                {agentActivity.label}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-[#d8f25a]">
                Section: {browserSync.section || "overview"}
              </span>
              {agentActivity.intent && (
                <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-[#9cb9a7]">
                  {agentActivity.intent}
                </span>
              )}
            </div>
          </div>
          {browserSync.error && (
            <div className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/15 px-3 py-2 text-xs text-amber-100">
              {browserSync.error}
            </div>
          )}
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_270px]">
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {(thinking || browserSync.loading) && !ended && (
            <div
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-4"
              aria-live="polite"
            >
              <div className="flex flex-col items-center gap-3 rounded-3xl border border-[#d8f25a]/40 bg-[#0b1810]/90 px-7 py-5 text-center shadow-2xl backdrop-blur-md">
                <div className="relative flex h-14 w-14 items-center justify-center">
                  <span className="absolute inset-0 animate-ping rounded-full bg-[#d8f25a]/25" />
                  <span className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-[#d8f25a] text-xl font-bold text-[#0e2216] shadow-lg">
                    S
                  </span>
                </div>
                <div className="flex h-5 items-center gap-1.5" aria-hidden="true">
                  <span className="mm-wave-bar h-4 w-1 rounded-full bg-[#d8f25a]" style={{ animationDelay: "0ms" }} />
                  <span className="mm-wave-bar h-5 w-1 rounded-full bg-[#d8f25a]" style={{ animationDelay: "150ms" }} />
                  <span className="mm-wave-bar h-3.5 w-1 rounded-full bg-[#d8f25a]" style={{ animationDelay: "300ms" }} />
                  <span className="mm-wave-bar h-5 w-1 rounded-full bg-[#d8f25a]" style={{ animationDelay: "450ms" }} />
                </div>
                <div>
                  <p className="text-xs font-semibold text-[#d8f25a]">
                    Sparky
                  </p>
                  <p className="mt-0.5 text-xs text-[#e8f3ec]">
                    {agentActivity.label || "Preparing your response…"}
                  </p>
                </div>
              </div>
            </div>
          )}
          {customer ? (
            <BrowserDemo
              autoPoll
              customerView
              key={conversation.demoSessionId}
              session={demoSession}
              onSessionUpdate={setDemoSession}
              liveView={{
                ...browserSync,
                screenshot: browserSync.screenshot || liveExplore?.screenshot || null,
                url: browserSync.url || liveExplore?.url || "",
                title: browserSync.title || liveExplore?.title || "",
              }}
            />
          ) : (browserSync.screenshot || frame) ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0b1810]">
              <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/5 px-3 py-2 text-xs text-[#9cb9a7]">
                <span className="truncate">
                  {browserSync.url ||
                    browserRun?.report?.workflows
                      ?.flatMap((w) => w.steps || [])
                      .at(-1)?.after?.url ||
                    browserRun?.url ||
                    conversation.product?.url}
                </span>
                <span className="ml-2 shrink-0 rounded-full bg-[#d8f25a]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#d8f25a]">
                  {browserSync.loading
                    ? "Navigating…"
                    : browserRun?.controlState === "paused"
                      ? "Paused"
                      : browserRun?.status || "Active"}
                </span>
              </div>
              <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#0b1810]">
                <img
                  className="h-full w-full object-contain"
                  src={browserSync.screenshot || frame}
                  alt="Latest product browser observation"
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-2xl border border-white/10 bg-[#0b1810]/60 text-sm text-[#9cb9a7]">
              No browser observation yet.
            </div>
          )}
          </div>
          <div className="flex min-h-0 flex-col gap-2 rounded-2xl border border-white/10 bg-[#0d1f14]/85 p-3">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#9cb9a7]">
                {conversation.status === "human_active"
                  ? customer
                    ? "Connected · Team"
                    : "Connected · Customer"
                  : "Live Call Stage"}
              </span>
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
            </div>
            <CallVideo
              vertical
              stream={stream}
              remoteVideo={remoteVideo}
              hasHuman={conversation.status === "human_active"}
              speaking={speaking}
              muted={muted}
              cameraOn={cameraOn}
              onToggleCamera={toggleCamera}
              ended={ended}
              roleLabel={customer ? "You" : "Team"}
              remoteLabel={customer ? "Team Member" : "Customer"}
            />
          </div>
          </div>
          {conversation.handoff &&
            ["waiting", "assigned", "accepted"].includes(
              conversation.handoff.status,
            ) && (
            <aside className="mt-4 rounded-2xl border border-amber-400/30 bg-amber-500/15 p-4 text-sm text-amber-100">
              <strong className="text-[#d8f25a]">Handoff · {conversation.handoff.status}</strong>
              <p className="mt-1">{conversation.handoff.reason}</p>
              {!customer && (
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap font-sans text-xs text-amber-50">
                  {conversation.handoff.summary}
                </pre>
              )}
              {customer &&
                ["waiting", "assigned"].includes(
                  conversation.handoff.status,
                ) && (
                  <>
                    <button
                      className="mt-3 text-xs font-medium text-[#d8f25a] underline"
                      onClick={() => run("resume", { cancel: true })}
                      disabled={busy}
                    >
                      Cancel handoff and return to AI
                    </button>
                    <form
                      className="mt-3 flex items-center gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        run("callback", { contact }).then((data) => {
                          if (data?.saved)
                            setError(
                              "Your callback request has been saved for the team.",
                            );
                        });
                      }}
                    >
                      <input
                        aria-label="Callback contact"
                        className="mt-0! min-w-0 flex-1 rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs text-white"
                        placeholder="Email or phone for a callback"
                        value={contact}
                        onChange={(event) => setContact(event.target.value)}
                        required
                        maxLength={500}
                      />
                      <button
                        className="shrink-0 rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216]"
                        disabled={busy}
                      >
                        Request callback
                      </button>
                    </form>
                  </>
                )}
            </aside>
          )}
        </div>
        {showTranscript && (
        <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#13291c]/85 p-4 shadow-lg xl:order-1">
          <div className="flex shrink-0 items-center justify-between border-b border-white/10 pb-2">
            <h2 className="text-base font-semibold text-white">Chat Room</h2>
            {hasOlder && messages.length > 0 && (
              <button className="text-xs text-[#d8f25a] underline" onClick={loadOlder}>
                Load earlier
              </button>
            )}
          </div>
          <div
            className="my-2 min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1"
            aria-live="polite"
          >
            {messages.map((message) => (
              <article
                className={`rounded-2xl p-3 text-sm ${
                  message.senderType === "customer"
                    ? "ml-6 border border-white/10 bg-[#0b1810] text-[#f1f8f3]"
                    : message.senderType === "system"
                      ? "border border-amber-400/25 bg-amber-500/10 text-amber-100"
                      : "mr-4 bg-[#2b4d36] text-white"
                }`}
                key={message.id}
              >
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#d8f25a]">
                  {message.senderType === "ai" ? "Sparky" : message.senderType}
                </p>
                <p className="whitespace-pre-wrap wrap-anywhere text-sm">
                  {message.content}
                </p>
                {message.metadata?.answer?.claims?.flatMap((claim, index) =>
                  claim.citations.map((cite, j) => (
                    <a
                      key={`${index}-${j}`}
                      className="mr-2 text-xs underline"
                      href={cite.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {cite.label}
                    </a>
                  )),
                )}
                {customer && message.senderType === "ai" && !ended && (
                  <button
                    className="mt-2 block text-xs underline"
                    onClick={() => {
                      spoken.current.delete(message.id);
                      speak(message);
                    }}
                  >
                    Retry voice
                  </button>
                )}
              </article>
            ))}
          </div>
          <form
            className="flex shrink-0 items-center gap-2 border-t border-white/10 pt-2.5"
            onSubmit={send}
          >
            <input
              aria-label="Call message"
              className="mt-0! min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-4 py-2.5 text-sm text-white"
              placeholder="Type your message…"
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={2000}
              disabled={ended}
            />
            <button
              className="shrink-0 rounded-full bg-[#d8f25a] px-5 py-2.5 text-sm font-semibold text-[#0e2216]"
              disabled={busy || ended || !text.trim()}
            >
              Send
            </button>
          </form>
        </div>
        )}
      </div>
      {ended && analytics && reportOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Demo analytics report"
        >
          <section className="max-h-[85vh] w-full max-w-4xl space-y-4 overflow-y-auto rounded-3xl border border-white/15 bg-[#13291c] p-6 text-[#e8f3ec] shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
                  DEMO ANALYTICS REPORT
                </p>
                <h2 className="mt-1 font-serif text-xl font-semibold text-white">
                  Post-call summary &amp; product insights
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-[#d8f25a]/15 px-3 py-1 text-xs font-medium text-[#d8f25a]">
                  {analytics.outcome} · {analytics.duration_seconds ?? 0}s
                </span>
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="rounded-full border border-white/20 px-3 py-1 text-xs font-medium text-[#d0e5d7] hover:border-[#d8f25a] hover:text-[#d8f25a]"
                >
                  Close
                </button>
              </div>
            </div>
          <p className="text-sm text-[#b7d3c2]">{analytics.summary}</p>
          {customer && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-[#0d1f14] p-3 text-sm">
              <span className="font-medium text-white">
                Were you satisfied with this demo?
              </span>
              <button
                type="button"
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${satisfactionChoice === true ? "bg-[#d8f25a] text-[#0e2216]" : "border border-[#d8f25a]/50 text-[#d8f25a]"}`}
                disabled={busy}
                onClick={() =>
                  run("satisfaction", { satisfied: true }).then((res) => {
                    if (res?.satisfaction) setSatisfactionChoice(true);
                  })
                }
              >
                {satisfactionChoice === true ? "✓ Satisfied" : "Yes, satisfied"}
              </button>
              <button
                type="button"
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium ${satisfactionChoice === false ? "bg-amber-500 text-slate-950" : "border border-white/20 text-[#d0e5d7]"}`}
                disabled={busy}
                onClick={() =>
                  run("satisfaction", { satisfied: false }).then((res) => {
                    if (res?.satisfaction) setSatisfactionChoice(false);
                  })
                }
              >
                {satisfactionChoice === false ? "Marked for follow-up" : "Needs follow-up"}
              </button>
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-[#0d1f14] p-4">
              <h3 className="text-sm font-semibold text-white">
                Questions asked ({analytics.questions_asked?.length || 0})
              </h3>
              <ul className="mt-2 space-y-2 text-xs text-[#b7d3c2]">
                {analytics.questions_asked?.length ? (
                  analytics.questions_asked.map((q, idx) => (
                    <li key={idx}>
                      <strong className="text-[#d8f25a]">{q.answeredBy}:</strong> {q.question}
                    </li>
                  ))
                ) : (
                  <li>No prospect questions recorded.</li>
                )}
              </ul>
            </div>
            <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 p-4">
              <h3 className="text-sm font-semibold text-amber-200">
                Confusion &amp; escalations ({analytics.confusion_points?.length || 0})
              </h3>
              <ul className="mt-2 space-y-2 text-xs text-amber-100">
                {analytics.confusion_points?.length ? (
                  analytics.confusion_points.map((pt, idx) => (
                    <li key={idx}>
                      <strong>{pt.question}</strong> — {pt.reason}
                    </li>
                  ))
                ) : (
                  <li>No confusion points detected.</li>
                )}
              </ul>
            </div>
            <div className="rounded-2xl border border-[#d8f25a]/25 bg-[#d8f25a]/10 p-4">
              <h3 className="text-sm font-semibold text-[#d8f25a]">
                Product team insights
              </h3>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-[#e8f3ec]">
                {analytics.product_insights?.map((ins, idx) => (
                  <li key={idx}>{ins}</li>
                ))}
              </ul>
            </div>
          </div>
          </section>
        </div>
      )}
      <audio ref={remote} autoPlay playsInline />
      <audio ref={audio} />
    </section>
  );
}
