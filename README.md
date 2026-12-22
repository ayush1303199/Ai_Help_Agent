# Meeting AI Assistant

Meeting AI Assistant is a desktop interview and meeting assistant built with
Electron, React, TypeScript, Vite, and a local Python AI service. It can listen
to spoken questions, meeting playback, or both, transcribe complete utterances,
and send grounded questions to a configured AI provider.

The application also supports resume and job-description context, reusable
candidate profiles, interview domain/background configuration, an always-on-top
answer overlay, document Q&A, and guarded Developer Agent workflows.

## Features

- **Meeting and interview question answering** grounded in transcript and
  configured context.
- **Voice-to-text interview flow** with silence detection, transcript cleanup,
  continuation handling, duplicate suppression, and question detection.
- **Three audio capture modes**:
  - Microphone (external microphone or headset).
  - System / Internal Audio (meeting, browser, speaker, or playback audio).
  - Microphone + System / Internal Audio.
- **Windows system-audio loopback** through Electron display capture.
- **Microphone device selection** with persisted device choice and safe fallback
  when a device is disconnected.
- **Resume, job-description, PDF, upload, and trained-profile context**.
- **Canonical interview configuration**:
  - Domain selection, including Software Engineer, Cloud Architect/Engineer,
    AI/ML Engineer, Custom Prompt, and Planning & Scheduling Engineer.
  - Searchable technical Background selection, including All Technologies,
    Swift (iOS), Kotlin (Android), and Dart/Flutter.
- **Candidate-grounded interview answers** that prioritize supplied evidence and
  avoid unsupported claims.
- **Always-on-top overlay** with:
  - AI search input.
  - Answer, Analysis, Summary, and Action Items tabs.
  - Opacity controls from 20% to 100%.
  - Visibility, minimize, auto-hide, bounds, and always-on-top preferences.
- **Runtime provider registry** with provider ordering, enable/disable controls,
  self-tests, and bounded fallback/retry behavior.
- **Developer Agent** workflows with project-scoped tools, approval gates, and
  verification.

## Application Modes

The top-level mode selector provides separate Meeting and Developer workspaces:

| Mode | Purpose |
| --- | --- |
| **Meeting** | Ask questions by text or voice, use interview context, transcribe meetings, and send answers to the overlay. |
| **Developer** | Inspect a user-selected project, search code, understand repository structure, plan/gate verification scripts (fail-closed without a verified OS sandbox), and create guarded change proposals. |

The Developer workspace is deliberately scoped to the selected project root. Its
read/search tools include directory listing, file reading, code search, symbol
search, repository mapping, reference lookup, and bounded context assembly.
Verification commands are selected from the project's declared scripts and remain
fail-closed in `projectProcessIsolation.cjs` when no verified OS sandbox runner is
configured (see [coding-agent-mutation-enforcement.md](docs/coding-agent-mutation-enforcement.md)). Change proposals use content
snapshots so a proposal cannot silently overwrite a file that changed after it
was reviewed.

Database inspection supports read-only health checks, schema browsing, and
queries for MySQL, PostgreSQL/Supabase, MongoDB, SQLite, and Java H2 databases.
H2 support uses the project's H2 JDBC driver JAR (or `H2_JAR`) and works with
file-based databases and H2 TCP servers. H2 in-memory databases are scoped to
the Java application's JVM and cannot be inspected from the separate agent
process.

## Architecture

```text
Electron main process
  ├─ secure overlay window and IPC
  ├─ Windows system-audio loopback handler
  └─ launches/coordinates the desktop UI

React + Vite renderer
  ├─ interview and chat UI
  ├─ microphone/system-audio capture
  ├─ MediaRecorder segmentation
  ├─ STT request pipeline
  ├─ context and profile management
  └─ answer overlay

Python FastAPI service
  ├─ HTTP API on http://localhost:3001
  ├─ WebSocket chat service on ws://localhost:3002
  ├─ PDF extraction
  ├─ audio transcription
  ├─ provider registry and self-tests
  └─ Meeting request handling
```

## Request and Audio Flow

Text requests follow this path:

```text
text input or overlay search
  -> request preparation and duplicate protection
  -> resume/JD/profile/document context resolution
  -> interview system prompt construction
  -> WebSocket request to the Python service
  -> provider selection, retry, fallback, and bounded compaction
  -> streamed answer and final response
  -> main chat and overlay Answer/Analysis/Summary/Action Items
```

Voice requests use the same final request path:

```text
microphone/system audio
  -> MediaRecorder segment
  -> silence/end-of-utterance detection
  -> POST /api/transcribe-audio
  -> transcript cleanup and technical-term normalization
  -> continuation joining and question detection
  -> complete question sent to the Meeting Assistant
```

Partial speech, repeated noise, and transcripts that are not a complete
question are not sent as AI questions. A failed provider request is surfaced as
an error; the UI does not claim that an answer or agent task completed when it
did not.

## Requirements

- Node.js 18 or newer.
- npm.
- Python 3.10 or newer.
- A configured AI provider API key. Groq is the default provider.
- Electron is required for system/internal audio capture.
- Windows 10/11 is recommended for built-in system loopback capture.

Python 3.14 currently emits an OpenAI/Pydantic compatibility warning during
startup. The warning does not prevent the service from running, but Python 3.10
through 3.13 may provide a quieter environment.

## Installation

Clone the repository and install the frontend/Electron dependencies:

```bash
npm install
```

Install the Python service dependencies:

```bash
python -m pip install -r server/requirements.txt
```

Create `server/.env` from the variables below. Do not commit this file:

```env
LLM_PROVIDER=groq
GROQ_API_KEY=your_groq_api_key

PORT=3001
WS_PORT=3002
MAX_PDF_MB=10
AI_MAX_TOKENS=384

# Optional: enable Google-backed results in the web browser
GOOGLE_CSE_API_KEY=your_google_custom_search_api_key
GOOGLE_CSE_CX=your_programmable_search_engine_id
```

For web Google results, create a Google Programmable Search Engine with the
desired search scope (whole-web search where available) and enable the Custom
Search JSON API in Google Cloud. Keep both values in `server/.env`; the API key
is used only by the backend and is never sent to the browser. The API returns
up to 10 results per page and supports at most 100 results for a query. The
Electron browser continues to load Google directly.

The Python service uses the configured provider preset model by default. The
model, base URL, priority, enable/disable state, fallback behavior, and API key
can be managed from **Configuration** (AI provider settings). A custom OpenAI-compatible
provider can be added there without changing source code.
Runtime provider configuration is persisted outside the repository, normally
under:

```text
~/.ai-help-agent/provider-config.json
```

API keys are not included in frontend local storage or provider-list responses.

### Provider presets

The Python provider registry includes presets for:

- Groq
- OpenAI
- Gemini
- Anthropic
- Cohere
- DeepSeek
- OpenRouter
- Mistral
- xAI
- Perplexity

Provider instances can be enabled or disabled, reordered by priority, self
tested, and used as bounded fallbacks for transient provider failures. The
active provider and non-secret provider metadata survive backend restarts in
the user configuration file.

Backend provider metadata is maintained in `server/src/provider_presets.py`,
while renderer provider choices are maintained in `src/config/providerPresets.ts`.
Runtime credentials remain outside source control.

### Architecture map

- `src/config/` — renderer runtime URLs, limits, and provider catalog.
- `src/ai/interviewContext.ts` — domain/background catalogs, persisted context,
  microphone device normalization/selection, and canonical interview context
  construction.
- `src/ai/interviewSystemPrompt.ts` — the canonical interview policy and
  prompt builder used by Direct and voice requests.
- `src/audio/` — transcript normalization and question preparation.
- `src/audio/sttService.ts` — the existing STT HTTP request boundary and
  response/error contract.
- `src/documents/documentService.ts` — shared PDF validation, extraction
  requests, and pasted Job Description normalization for Resume and Job
  Description inputs.
- `src/context/` — Resume, Job Description, profile, and document context
  resolution.
- `src/ui/` — answer, context, provider, confirmation, and overlay-facing UI.
- `server/src/provider_presets.py` — backend provider catalog.
- `server/src/provider_registry.py` — provider discovery, selection, health,
  and fallback state.
- `server/src/index.py` — HTTP/WebSocket boundary and request orchestration.
- `electron/` — native window, display/overlay, IPC, and desktop capture
  boundary.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `LLM_PROVIDER` | `groq` | Default provider type. |
| `<PROVIDER>_API_KEY` | unset | API key for a configured provider, for example `GROQ_API_KEY` or `OPENAI_API_KEY`. |
| `PORT` | `3001` | FastAPI HTTP port. |
| `WS_PORT` | `3002` | Chat WebSocket port. |
| `MAX_PDF_MB` | `10` | Maximum accepted PDF size in megabytes. |
| `AI_MAX_TOKENS` | `384` | Maximum provider response tokens. |
| `GOOGLE_CSE_API_KEY` | unset | Server-only Google Custom Search JSON API key for web browser results. |
| `GOOGLE_CSE_CX` | unset | Programmable Search Engine ID used by the server-side web search endpoint. |
| `AI_MAX_INPUT_CHARS` | `14000` | Maximum compacted model input size. |
| `AI_MAX_MESSAGE_CHARS` | `1800` | Maximum individual message size. |
| `AI_MAX_SYSTEM_CHARS` | `13000` | Maximum system-prompt size. |
| `AI_CODING_CONTEXT_BUDGET_TOKENS` | `6000` | Coding Agent application context ceiling. The complete serialized provider request is preflighted using a conservative UTF-8 byte estimate, a 35% safety margin, and the output reservation; a configured provider input limit or declared model context window can lower it. |
| `AI_CODING_PROVIDER_INPUT_LIMIT_TOKENS` | `0` (unset) | Optional configured provider input limit, used separately from the model context window. |
| `AI_PROVIDER_CONFIG_PATH` | `~/.ai-help-agent/provider-config.json` | Override the provider metadata path. |
| `TRANSCRIPTION_MODEL` | provider default | Override the speech-to-text model. |
| `TRANSCRIPTION_LANGUAGE` | provider default | Optional transcription language hint. |
| `TRANSCRIPTION_PROMPT` | technical vocabulary prompt | Improve recognition of technical terms. |
| `AI_AUTO_FALLBACK` | enabled | Set to `false` to disable provider fallback. |

The renderer also accepts Vite environment overrides, so development, staging,
and packaged launches do not need API URLs or client limits hardcoded in
`App.tsx`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:3001` | HTTP API base URL. |
| `VITE_WS_URL` | `ws://localhost:3002` | Chat WebSocket URL. |
| `VITE_MAX_CHAT_HISTORY_MESSAGES` | `4` | Number of recent chat messages retained per request. |
| `VITE_MAX_CHAT_MESSAGE_CHARS` | `900` | Maximum client-side chat message length. |
| `VITE_MAX_CONTEXT_CHARS` | `6000` | Client-side context budget. |
| `VITE_MAX_PDF_SIZE_BYTES` | `20971520` | Maximum client-side PDF size. |
| `VITE_PDF_CONTEXT_BUDGET_RATIO` | `0.65` | Fraction of context budget available to extracted PDF text. |
| `VITE_PDF_UPLOAD_TIMEOUT_MS` | `20000` | PDF upload timeout. |
| `VITE_SYSTEM_AUDIO_SILENCE_MS` | `1800` | Silence after speech before an utterance is submitted to STT and the Meeting Assistant. |
| `VITE_SYSTEM_AUDIO_LEVEL_THRESHOLD` | `2` | System-audio level threshold. |
| `VITE_AUDIO_CONTINUATION_TIMEOUT_MS` | `3000` | Maximum wait for speech that continues an incomplete or short transcript. |
| `VITE_AUDIO_CONTINUATION_MAX_CHARS` | `240` | Maximum incomplete transcript length eligible for continuation. |
| `VITE_AUDIO_SHORT_FRAGMENT_MAX_WORDS` | `2` | Maximum word count treated as a possible speech fragment. |
| `VITE_AUDIO_SHORT_FRAGMENT_MAX_DURATION_MS` | `5000` | Maximum segment duration eligible for short-fragment continuation. |

## Running the Application

### Full Electron development mode

Use this for the complete application, including microphone and internal
system-audio capture:

```bash
npm run dev
```

The launcher starts:

- Python HTTP API: `http://localhost:3001`
- Python WebSocket service: `ws://localhost:3002`
- Vite renderer: `http://localhost:5174`
- Electron desktop application

The launcher performs a preflight check and refuses to stop unrelated
processes that already own the required ports.

The equivalent explicit command is:

```bash
npm run electron:dev
```

To run only the startup checks:

```bash
npm run preflight
```

### Start the Electron shell manually

If the backend and Vite renderer are already running:

```bash
npm run electron:start
```

### Renderer-only development

```bash
npm run web:dev
```

This starts a browser-only Vite session. It is useful for UI work, but it does
not provide Electron's native system-audio loopback handler. Browser audio
capture requires a user-selected source in the browser picker. To avoid sharing
the whole screen, select the Chrome tab playing audio and enable **Share with
tab audio**. Use `npm run dev` for native system-wide loopback without a share
picker.

### Start the Python service directly

```bash
npm run server:dev
```

The service can also be started with Uvicorn:

```bash
cd server
python -m uvicorn src.index:app --host 0.0.0.0 --port 3001
```

The Uvicorn command exposes the HTTP application only. Use
`npm run server:dev` or `npm run dev` when the WebSocket chat service on port
3002 is also required.

### Preview a production build

```bash
npm run build
npm run preview
```

## Audio Capture

Open **Meetings** and choose an audio source:

1. **Microphone** — captures the selected microphone from
   **Context → Audio → Microphone**.
2. **System / Internal Audio** — in a browser, captures audio from a selected
   tab/window/screen through the browser's display-media picker. Selecting a
   tab avoids sharing the whole screen. Electron provides native system-wide
   loopback without a share picker.
3. **Microphone + System / Internal Audio** — mixes both sources into one
   recording stream.

In **Speech recognition settings**, enable **Review transcript before sending**
to pause each recognized question for review. Edit it, send it to the AI, or
skip it; up to 30 pending questions are stored as text on this device and
restored after an app restart. The selected history retention policy also
expires pending reviews; custom-date deletion clears the queue on that date.
Audio is not saved for this queue. This option is saved on the device and is
off by default, preserving automatic hands-free answers.

All saved conversations use one configurable local retention period: 30 days
by default, with 7-day, 60-day, 90-day, and manual-only options in the Chat
history modal or Meeting setup. Expired conversations are pruned on load and
while the app is running. A custom future calendar date can instead be selected
to delete all saved conversations, transcripts, and Meeting answers on that
local date; after deletion, the policy returns to the 30-day default. Records
without a valid timestamp are preserved rather than deleted based on uncertain
dates.

For system audio:

- In a browser, select the tab playing audio and enable **Share with tab audio**
  to avoid sharing the whole screen. Browser security requires a source
  selection; audio capture without a share picker is not available to websites.
- For native system-wide loopback, run the Electron desktop app.
- Make sure the meeting, browser, or other playback source is producing sound.
- Use **Test Audio** before **Start Listening**.
- In the capture permission flow, allow audio sharing.
- On Windows, the app uses the selected display/window playback source and
  records the loopback audio track; the video track is discarded.
- On macOS 13 or later, the Electron app uses native system-audio loopback.
  macOS 14.2 or later also requires **System Audio Recording** permission in
  **System Settings → Privacy & Security**. The packaged app includes the
  required usage description. When developing from a terminal or IDE, macOS
  may attribute this permission to that parent app, which must also provide the
  usage description; otherwise, test with a packaged app.
- macOS versions before 13 and Linux do not use the native loopback path. A
  virtual audio input such as BlackHole may be needed on supported older
  setups; the application does not install or configure third-party drivers.

If a requested system-audio source cannot be opened, the app reports the
failure instead of silently claiming that system audio is connected.

## Interview Context

The **Context** panel provides:

- Domain.
- Searchable Background technology chips.
- Microphone selector.
- Resume PDF upload.
- Job Description PDF upload or pasted text.
- Session uploads.
- Reusable trained profiles.

The selected Domain and Background are inserted into the interview system
prompt as focus signals. Resume, job-description, profile, and uploaded
documents remain evidence sources. Background selections do not prove that a
candidate has experience with a technology; answers must rely on supplied
candidate evidence.

Context configuration is persisted locally under the versioned key
`interview-context-v1`. Saved legacy domain names are migrated to their current
canonical labels.

The configuration shape is:

```ts
{
  domain: string | null;
  background: string[];
  microphoneDeviceId: string | null;
}
```

Microphone IDs are used only to restore the local input-device selection. They
are not included in the interview prompt, provider diagnostics, or AI request
metadata.

## Overlay

Use the **Overlay** control to open the answer window. The overlay is an
always-on-top Electron window and can be configured with:

- Opacity increase/decrease controls.
- Answer, Analysis, Summary, and Action Items tabs.
- AI search from the overlay.
- Minimize, hide, close, and restore actions.
- Auto-hide delay.
- Always-on-top behavior.
- Window size and position persistence.

Overlay preferences are stored in the Electron user-data directory, not in the
repository.

The overlay receives its final answer from the same completion boundary as the
main chat. This keeps overlay search, voice answers, typed answers, and derived
tabs consistent. Analysis, Summary, and Action Items are generated from the
completed answer when the provider does not return separate tab content.

## Developer Agent

Developer mode is intended for repository-aware assistance, not unrestricted
computer control. The user first selects a project folder. All file and
verification operations are checked to remain inside that project root.

Available project operations include:

- Choose, clear, and inspect the selected project.
- List directories and read selected source files.
- Search source text, symbols, definitions, and references.
- Build a deterministic repository map with languages, frameworks, entry points,
  source directories, test directories, and configuration files.
- Assemble bounded code context for an AI request.
- Plan and gate approved project verification scripts (fail-closed without a verified OS sandbox).
- Request a change proposal from searched files.
- Approve and apply a proposal only after content snapshots still match.
- Inspect task state, progress, verification results, and audit events.

The Developer Agent rejects path traversal, unsafe command syntax, arbitrary
shell commands, access outside the selected root, and attempts to expose
credentials. The Developer Agent state and context are isolated from the
Meeting workspace.

## Persistence and Local Data

| Data | Storage |
| --- | --- |
| Interview Domain, Background, microphone selection | Browser local storage, `interview-context-v1`. |
| Chat and current UI state | Renderer session state. |
| Overlay bounds, opacity, active tab, auto-hide, always-on-top | Electron user-data directory. |
| Provider order, enabled state, active provider, non-secret metadata | `~/.ai-help-agent/provider-config.json` by default. |
| Provider API keys | Running service memory and environment/runtime configuration; never source control. |
| Developer journal and audit events | Local Electron application data. |
| Uploaded resume, job description, and documents | Local application/session state unless included in an AI request. |

Delete the provider configuration file only when you intentionally want to
remove saved runtime provider settings. Deleting it does not revoke an API key
at the provider.

## HTTP API

The Python service exposes these main endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Provider and service health status. |
| `GET /api/settings/providers` | List configured providers without secrets. |
| `GET /api/settings/providers/capabilities` | Provider capability information. |
| `POST /api/settings/providers` | Add or update a provider. |
| `POST /api/settings/provider` | Configure the active provider through the compatibility endpoint. |
| `PATCH /api/settings/providers/{provider_id}` | Update provider metadata or enabled state. |
| `DELETE /api/settings/providers/{provider_id}` | Remove a provider. |
| `POST /api/settings/providers/reorder` | Change provider priority. |
| `POST /api/settings/providers/self-test` | Test provider connectivity/capabilities. |
| `POST /api/extract-pdf` | Extract text from a PDF upload. |
| `POST /api/transcribe-audio` | Transcribe a recorded audio segment. |

The chat WebSocket endpoint is:

```text
ws://localhost:3002/meeting
```

The Meeting renderer sends chat payloads over WebSocket and receives token,
done, and error events. The service keeps provider diagnostics bounded and does not
include microphone device IDs in prompts or provider metadata.

## Important Project Files

```text
electron/
  main.cjs                  Electron windows, IPC, overlay, system loopback
  preload.cjs               Context-isolated renderer API

src/
  App.tsx                   Shared app shell, provider/context services, navigation, and history
  features/
    meeting/                 Meeting page, audio/STT controller, and transport
    coding/                  Coding page, workspace, and Developer pipeline controller
  Overlay.tsx               Answer overlay UI
  audio/transcriptUtils.ts  Transcript cleanup and question detection
  ai/interviewContext.ts    Domain, Background, microphone persistence
  ai/interviewSystemPrompt.ts
                            Grounded interview prompt builder

server/src/
  index.py                  FastAPI routes, WebSocket, STT, provider boundary
  provider_registry.py      Provider lifecycle, persistence, and fallback

scripts/
  test-all.mjs              Aggregate regression suite
  interview-context-test.mjs
                            Context and microphone selection tests
  configuration-ui-test.mjs
                            Configuration action and modal wiring test
  interview-context-backend-test.py
                            Provider-boundary metadata test
```

## Verification

Run the focused checks:

```bash
npm run test:meeting-ui
npm run test:meeting-audio
npm run test:interview-context
python scripts/interview-context-backend-test.py
```

Run the overlay and context UI checks:

```bash
npm run test:overlay
npm run test:context-dialog
npm run test:configuration-ui
```

Run the Developer Agent checks:

```bash
npm run test:developer-agent
npm run test:developer-gates
npm run test:developer-lifecycle
```

Run the isolated Electron Coding Agent workflow checks:

```bash
npm run test:electron-e2e
npm run test:electron-e2e-cancel
npm run test:electron-broker-e2e
npm run test:electron-broker-e2e-cancel
```

Each command starts a separate Electron process with its own temporary user
data, empty project workspace, backend, Vite server, and loopback-only ports;
it does not attach to an already-running desktop instance. The default scenario
uses a test-only adapter to approve one validated proposal, while the cancel
scenario cancels through the preload bridge before apply. Both use an
unconfigured provider, do not execute generated project code, and remove only
the temporary root created by the harness. These checks verify Electron and
the real renderer/preload/IPC workflow, not live-provider behavior.

Browser-only Coding Agent project creation uses a dynamically assigned
loopback broker started by Electron. Electron registers only opaque project
handles and root hashes; the browser discovers the registered handle through
the authenticated backend, receives a short-lived lease, and must obtain the
native desktop approval for the exact proposal before the existing Developer
Agent applies and verifies files. The browser never submits a trusted
filesystem path to the broker or an approval flag. Its attach request is
validated against the broker's app-owned root registration. Run the broker contract and backend
discovery checks with:

```bash
npm run test:trusted-broker
```

The backend keeps browser workspace authorization per persistent browser
session; the process-global backend project state is not used as proof for a
browser lease. A browser path can be attached only when its canonical root is
already registered by the trusted desktop app. The standalone `server:dev`
browser host has no native folder-picker/renderer-owner capability of its own,
so a browser-only session cannot authorize a new folder by pasting a path; use
the trusted desktop app to select and register it first. Broker health is
reported separately from project authorization, and an unavailable broker
does not grant a lease. Project command execution remains blocked unless the
OS isolation gate is verified.

These broker threat tests use a deterministic test delegate and do not make a
provider request. The Electron workflow commands above remain the
real-renderer/preload/IPC integration checks. The broker Electron scenarios
exercise the browser-fetch transport and actual broker-to-Developer-Agent
materialization path with the same isolated workspace and test-only approval
adapter.

Run protocol and provider compatibility checks:

```bash
npm run test:phase8
npm run test:gemini-protocol
```

Run the full checks:

```bash
npm test
# equivalent:
npm run test
npm run lint
npm run typecheck
npm run build
git diff --check
```

The following commands require live provider credentials, a running service,
or an interactive Electron/browser environment and are not part of the normal
offline test pass:

```bash
npm run validate:provider-live-e2e
```

The provider live check uses the Meeting WebSocket and the authenticated Coding
WebSocket separately. Set `AI_CODING_AUTH_TOKEN` to the same ephemeral value
when starting the backend and when running the check; do not store it in source
control.

The live Electron audio path should be verified manually by testing each
source mode:

1. Microphone.
2. System / Internal Audio.
3. Microphone + System / Internal Audio.

## Troubleshooting

### Cannot reach the AI server

Check the service health endpoint:

```text
http://localhost:3001/api/health
```

If it is unavailable, run `npm run server:dev` or restart with `npm run dev`.
Confirm that ports 3001 and 3002 are not owned by an unrelated process.

### Internal audio is unavailable

- Confirm that the app is running in Electron.
- Do not use only `npm run web:dev`.
- Confirm that playback audio is active.
- Allow display and audio capture.
- Use **Test Audio** and select a playback source.
- Check the platform's loopback or virtual-device configuration.

### Microphone is unavailable

- Open **Context → Audio → Microphone**.
- Select an available input device.
- Check the operating-system microphone permission.
- Disconnect/reconnect the device and reopen the selector.
- Restart the Electron app if the operating system has changed the device list.

### Provider errors or rate limits

- Check `/api/health`.
- Open Configuration and run a provider self-test.
- Confirm the configured model supports the selected operation.
- Configure a second provider and enable fallback when appropriate.
- Retry after a provider rate limit window expires.

### Electron launcher or broken-pipe errors

- Restart with `npm run dev` after closing stale Electron/Vite processes.
- Confirm ports 3001, 3002, and 5174 are available.
- A Windows `EPIPE`/broken-pipe message from a closing Electron child process
  is handled narrowly by the launcher; unrelated startup errors remain visible.
- If the launcher reports a child exit, check the backend health endpoint and
  the terminal output rather than relying only on the wrapper's final exit code.

### PDF or document answers are generic

- Confirm the document appears in the active session context.
- Use a focused question that refers to the document.
- For interview answers, select the correct profile, Resume, and Job
  Description before submitting the question.

## Security and Privacy

- Never commit `.env`, API keys, provider config files, or captured documents.
- API keys are sent only to the local service and are not rendered in provider
  list responses.
- Provider diagnostics use bounded metadata and redact sensitive error fields.
- Microphone device IDs are retained only for local device selection and are
  not sent to the AI provider.
- Developer Agent actions are project-scoped and require the existing approval
  gates.
- Uploaded documents and chat history are handled locally by the application
  unless their content is included in an AI request.
- The development service listens on `0.0.0.0` for local Electron coordination;
  do not expose ports 3001 or 3002 directly to the public internet. Use a
  firewall or bind to a restricted interface for shared environments.

## Optional Neural Semantic Search (`fastembed`)

Dense neural embeddings for `semantic_search` are **strictly optional** so offline and packaged builds stay lightweight. By default, `SemanticVectorIndex` uses `lexical_fallback` mode. To enable local neural embeddings, install the pinned optional dependency in your Python environment:

```text
pip install -r server/requirements-semantic.txt
```

Model weights are cached outside the repository under `%LOCALAPPDATA%\Ai_Help_Agent\embedding_cache`.

## License

No license file is currently included in this repository.
