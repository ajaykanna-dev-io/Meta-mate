# Calls and human handoff

## Architecture and migration

Existing authentication and user IDs are preserved. Supabase PostgreSQL stores the
new organizations, owner/support memberships, published agents, conversations,
participants, call sessions, messages, presence, handoffs, notifications, voice
deduplication records and analytics events. Existing browser runs supply action
evidence; no duplicate action store was introduced.

`apps/api/migrations/006_calls_and_handoff.sql` is additive, idempotent, tested and
applied to the configured Supabase database. New tables have RLS enabled without
direct browser policies. The existing Node database connection performs authorized
operations, enforcing customer ownership and organization membership. Supabase Auth
was not introduced.

`007_team_departments.sql` adds department mapping and has also been applied.
The existing `owner`/`support` permission roles remain separate from departments:
Customer Support, Sales, Human Resources, Operations and Product. Each published
agent has a handoff department. Only that department's members and the workspace
owner can inspect or accept its incoming requests; available matching teammates
receive assignment and notifications.

See [architecture](plan4-architecture.md) and [socket contracts](plan4-socket-events.md).

## Run the app

Restart existing Node and Python processes to load the changes. Use three terminals:

```powershell
cd C:\Meta_mate\services\agent
.\venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

```powershell
cd C:\Meta_mate\apps\api
npm install
npm run db:migrate
npm run dev
```

```powershell
cd C:\Meta_mate\apps\web
npm install
npm run dev
```

Keep WEB_ORIGIN and VITE_API_BASE_URL consistent, including localhost versus
127.0.0.1. Microphones require localhost or HTTPS. Run a single Uvicorn worker.

## Environment variables

| File | Variables |
|---|---|
| apps/api/.env | Existing DATABASE_URL, WEB_ORIGIN, PORT, AGENT_BASE_URL, AGENT_INTERNAL_TOKEN, NODE_ENV |
| services/agent/.env | Existing GEMINI_API_KEY, GEMINI_MODEL, matching AGENT_INTERNAL_TOKEN |
| services/agent/.env | Optional GEMINI_STT_MODEL; defaults to GEMINI_MODEL |
| services/agent/.env | Optional GEMINI_TTS_MODEL; defaults to gemini-3.8-flash-lite-tts |
| services/agent/.env | Optional GEMINI_TTS_VOICE; defaults to Kore |
| apps/web/.env | Existing VITE_API_BASE_URL |
| apps/api/.env | Optional TURN_URL and TURN_SECRET for coturn REST credentials |

The current Gemini key was verified with actual speech generation/transcription.
Keys and internal tokens stay server-side. Configured TURN credentials are derived
with a ten-minute expiry. TURN service provisioning remains an external dependency;
direct local WebRTC audio was tested, cross-network TURN connectivity was not.

## Use the portals

1. Discover a product in Products and wait until it is ready.
2. Open Agent portal, create a workspace, select that product and publish an agent.
3. Add an existing teammate account by email; set support availability to Available.
4. Use a separate customer account, open Customer portal and select Start call.
5. Ask by text or press Speak to AI, then Send recording. Recordings stop after
   15 seconds. Gemini speaks verified answers; speaker mute and voice retry are available.
6. Start browser demo. Actual screenshots and checked actions appear. Narration is
   saved only after verification; the browser waits before its next workflow. Muting
   audio allows automatic continuation. Continue walkthrough recovers a paused view.
7. Request a human or ask about custom pricing. The support desk receives the reason,
   transcript summary and browser context. Acceptance joins the existing conversation.
8. Both participants press Enable audio. The teammate can send text, ask AI privately,
   return control to AI or end the call. Previous IDs and transcript remain intact.
9. Waiting customers can cancel or save a callback. Callbacks stay in the support queue
   after call end until marked contacted. Reload restores the same active conversation.

### Create and use a teammate account

1. The teammate creates a normal MetaMate account with their own email/password
   in a separate browser profile or incognito window. Owners do not share passwords.
2. The workspace owner opens Agent portal, enters that email in Add a support
   teammate and selects the appropriate department. This saves server-side membership.
3. The teammate chooses Team login or opens `http://localhost:5173/?portal=team`.
   The support desk opens by default and starts Available while kept open. Their
   displayed permission and department come from the database, never login form data.
4. Customers use Customer login, which opens the published-agent catalog. New calls
   automatically request a grounded spoken introduction and queue the real browser
   walkthrough. No customer message is fabricated for this introduction.

The call screen places live camera previews and transcript alongside the product
browser. Enable camera explicitly to start a local preview; the accepted teammate's
camera can join the same WebRTC call. Camera tracks stop on call end. Video is not
recorded or stored, as requested; the text transcript remains saved. MetaMate uses an
AI status tile and real voice, not a fabricated human video avatar.

## Changed modules

- Node: organizations.store.js, calls.store.js, calls.service.js, calls.routes.js,
  calls.socket.js, calls.voice.js, calls.media.js, handoff.store.js, transaction/error
  helpers; existing auth/app/server and browser worker wiring.
- Python: voice.py and authenticated voice endpoints; conversation intent and
  attributed human evidence; lease-bound browser pause/resume and narration holds.
- React: calls/CustomerPortal.jsx, AgentPortal.jsx, CallPanel.jsx, audio.js,
  useHumanAudio.js; new sidebar destinations using the existing design and Tailwind.

## Tests

```powershell
cd C:\Meta_mate\apps\api
npm test
cd C:\Meta_mate\apps\web
npm run build
cd C:\Meta_mate\services\agent
.\venv\Scripts\python.exe -m unittest discover -p 'test_*.py'
```

Automated checks cover ownership and tenant boundaries, cookie revocation, publication,
call/message idempotency, socket reconnects, stale AI suppression, off-topic redirects,
pricing escalation, waiting/callback retention, human context, browser pause
acknowledgements and disconnect recovery, alongside existing authentication/discovery tests.

Live acceptance uses only an isolated in-memory PGlite database:

- apps/api/scripts/plan4-acceptance-server.js: test accounts and published agent based
  on previously captured public product evidence. API 5012, Python 8012, web 5175.
- services/agent/smoke_voice.py: real Gemini speech-to-transcription round trip.
- services/agent/smoke_calls.py: two browser contexts, synthetic microphone through
  the real recording encoder, live STT/LLM/TTS playback, actual WebRTC inbound audio
  packets, teammate reply, AI resume and reload retaining conversation/call IDs.
- services/agent/smoke_call_browser.py: three live Books to Scrape workflows, three
  verified narrations, desktop/mobile screenshots and no mobile horizontal overflow.
- services/agent/smoke_call_fallback.py: automatic pricing escalation, real spoken
  waiting notice, callback retention after call end and teammate completion through UI.
- services/agent/smoke_team_camera.py: real Gemini spoken introduction and automatically
  started browser; separate team login, owner-assigned department, both live cameras,
  mobile layout and camera cleanup after ending the same conversation. Passed with
  synthetic camera devices and live Gemini; report: `.artifacts/team-camera-acceptance.json`.

Latest baseline results: **30 Node tests passed, 23 Python tests passed, frontend production
build passed**. Live voice/handoff/reconnect, WebRTC audio packets, three browser
workflows and callback fallback checks passed. Reports are in `.artifacts/plan4-*.json`.

Reports/screenshots are in ignored .artifacts/. Live tests require public network
access, Chromium, Gemini quota, the captured discovery fixture, and the synthetic
microphone fixture generated with voice.py. They do not test a physical microphone
or participants on two remote networks.

## External dependencies and limits

Reliable human audio across restrictive networks needs an external TURN service.
Teammates receive in-app notifications and a persisted support queue; email/SMS is
not connected. This release supports voice, live camera previews, human camera
handoff and text. Photorealistic AI avatars, saved video recordings, human
speech transcription, calendar booking and multi-worker browser routing remain
separate integrations. Open browser state is preserved only while its process and
execution lease are alive; interrupted runs are reported truthfully.
