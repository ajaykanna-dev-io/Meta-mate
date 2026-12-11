# Plan 4 implementation record

## Audit

The checked-out application uses Express authentication with scrypt passwords and
opaque HttpOnly session cookies, backed by `public.users` and `auth_sessions`.
Supabase hosts PostgreSQL; Supabase Auth is not the application's identity provider.
The user explicitly chose to retain that authentication and existing user IDs.
Organizations, role membership, published agents, portals, real-time calls, and voice
were added as modules. Existing product discovery, browser runs,
website questions, evidence-grounded chat, and their APIs remain available.

## Relationships

```mermaid
erDiagram
  users ||--o{ organization_members : joins
  organizations ||--o{ organization_members : authorizes
  organizations ||--o{ products : publishes
  products ||--o{ ai_agents : describes
  ai_agents ||--o{ conversations : serves
  users ||--o{ conversations : customer
  demo_sessions ||--o| conversations : supplies_browser_context
  conversations ||--o{ conversation_participants : contains
  conversations ||--|| call_sessions : maintains
  conversations ||--o{ conversation_messages : persists
  conversations ||--o{ human_handoff_requests : escalates
  organizations ||--o{ human_agent_presence : tracks
  conversations ||--o{ conversation_events : audits
```

`conversationId` is the canonical identifier in HTTP, Socket.IO rooms, voice requests,
and browser associations. `callSessionId` and `demoSessionId` are stable related IDs;
handoff never creates another conversation or call. Existing browser run evidence
is reused instead of duplicating screenshots and actions into another system.

## Lifecycle and control

Implemented transitions are `ai_connecting -> ai_active -> waiting_for_human ->
human_active -> ai_active -> completed`. Other schema statuses are reserved for
future providers. Acceptance returns `ready: false` until the browser acknowledges
its pause; retrying acceptance preserves the conversation.
Failures and timeouts are terminal or explicitly recoverable states. Every handler
change increments a control epoch. AI answers and narration must match the current
epoch and pending customer message before persistence and broadcast. Browser actions
pause at a verified checkpoint before human activation. A lost browser process is
reported as interrupted; an expired process is never claimed to have resumed.

Handoff assignment uses row locks and conditional writes, with one active request per
conversation and one active call per representative. Summaries quote persisted
conversation facts, outstanding questions, and browser results. Offline notifications
and waiting requests persist. Explicit customer contact requests remain in the queue.

## Audio

Gemini provides utterance transcription and speech synthesis using the existing
server-side key. Microphone utterances travel over bounded authenticated HTTP requests;
continuous raw audio never travels through Socket.IO. Grounded answers are checked
before synthesis. A customer interrupt cancels playback and invalidates pending AI
output. Human audio uses WebRTC with authenticated Socket.IO signaling; TURN settings
are required for reliable connectivity across restrictive networks. No provider key
is sent to the browser.

## Incremental gates

1. Audit and schema design; validate migrations and tenant constraints.
2. Test call creation/end, ownership, publication, and idempotent reconnect identity.
3. Authenticate sockets; test room access, durable messages, deduplication, presence.
4. Connect grounded AI, verified browser events, and audio boundaries.
5. Test assignment, pause, human responses, return to AI, and unavailable-agent flow.
6. Integrate portals and call UI; run browser, audio, reconnect, and isolation checks.

See the Socket.IO event contract for payloads and final test/operating notes as the
implementation progresses. External audio and TURN dependencies must be reported
separately from locally verified behavior.

## Operational boundaries

Use one Node process and one Uvicorn worker. Browser channels and the default
Socket.IO adapter are in memory; multiple instances need shared coordination and
worker routing. Calls end after 15 minutes without heartbeats or two hours total.
Disconnected teammates have a 30-second grace period before handoff returns to
waiting with AI paused. Browsers retain the existing 15-minute run limit and
five-minute website-question timeout. An expired browser is never shown as recovered.

Reasoning uses bounded recent context: 40 saved messages, six recent LLM turns,
six attributed teammate confirmations, discovered pages and verified observations.
Full transcripts persist with cursor pagination. Raw audio is not stored. Human
speech is peer-to-peer and is not transcribed; human text replies become scoped
evidence when AI resumes.
