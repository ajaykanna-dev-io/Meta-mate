# Plan 4 Socket.IO contract

Connect to the Node API with `io(origin, { withCredentials: true })`.
Authentication reuses the existing HttpOnly cookie. The server checks Origin and
revalidates login on every command, then rechecks access before broadcasting.
Supplied sender IDs, roles, and room names never grant access.

Acknowledgements are `{ ok: true, data }` or `{ ok: false, error: "Message", code }`.
Commands are limited to 120 per user per minute. Media signals are bounded to 16 KB.
Audio recordings use HTTP, never Socket.IO.

| Client command | Payload | Permission |
|---|---|---|
| `call:start` | agentId, clientRequestId | Published agent; one active customer call |
| `conversation:join` | conversationId | Customer or accepted teammate |
| `conversation:leave` | conversationId | Current participant |
| `conversation:message` | conversationId, clientMessageId, content | Participant |
| `human:message` | Same message payload | Active teammate |
| `call:end` | conversationId | Participant |
| `call:heartbeat` | conversationId | Participant; browser sends every 20 seconds |
| `call:mute` | conversationId, muted | Participant |
| `human:availability` | organizationId, status | Owner/support; available, away, offline |
| `handoff:request` | conversationId, reason | Customer |
| `handoff:cancel` | conversationId | Waiting customer |
| `human:accept` | conversationId | Owner/support other than the customer |
| `ai:resume` | conversationId | Active teammate |
| `ai:interrupt` | conversationId | Customer under AI control |
| `ai:assist` | conversationId, question | Active teammate; private draft |
| `rtc:signal` | conversationId, signal | Accepted human-call participants |

`rtc:signal.signal` contains type `ready`, type `offer|answer` with `sdp`, or type
`candidate` with the browser's serialized RTCIceCandidate. The server derives the
peer from the accepted conversation and forwards only to that authenticated user.

| Server event | Data |
|---|---|
| `conversation:message` | Saved id, sequence, conversationId, senderType, content, metadata, createdAt |
| `ai:thinking` | `{ thinking }` |
| `ai:response` | Verified saved AI message; transcript event is authoritative |
| `ai:paused`, `ai:resumed` | Refresh the conversation snapshot |
| `handoff:waiting` | `{ request }` |
| `handoff:incoming` | `{ conversationId, request }`; private teammate notification |
| `human:joined`, `human:left` | `{ userId }`; refresh state/audio |
| `ai:assist` | Saved support-only message; private teammate room |
| `browser:action` | `{ runId, step }`; includes checked verified flag |
| `call:ended` | `{ conversation }` |
| `call:mute` | `{ userId, muted }` |
| `rtc:signal` | `{ conversationId, userId, signal }` |

Conversation rooms are server-controlled `conversation:{id}`; private rooms are
`user:{id}`. Messages commit before ordered broadcast. Stale AI epochs are discarded.
On reconnect, join the existing conversation: the acknowledgement includes its
snapshot and persisted messages. Never create a call as a reconnect side effect.
HTTP GET `/api/calls/active` restores the customer's call; the support queue restores
accepted calls. Message history supports before/after sequence cursors.
