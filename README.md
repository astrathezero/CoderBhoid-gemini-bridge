<div align="center">
  <h1>Gemini Bridge</h1>
  <p><strong>Universal Webchat Harness, OpenAI &amp; Anthropic API Proxy, and Multi-Tab Agent Bridge</strong></p>
  <p>
    Forked from <a href="https://github.com/CoderBhoid/gemini-bridge"><strong>CoderBhoid/gemini-bridge</strong></a> by <strong>Bhoid</strong> (<a href="https://github.com/CoderBhoid">@CoderBhoid</a>)<br />
    Extended by <strong>AstraTheZero</strong> (<a href="https://github.com/astrathezero">@astrathezero</a>)
  </p>
  <p>
    <a href="https://github.com/astrathezero/CoderBhoid-gemini-bridge"><img src="https://img.shields.io/badge/extension-v1.2.0-EC5E27?style=for-the-badge" alt="Extension Version" /></a>
    <a href="https://github.com/CoderBhoid/gemini-bridge"><img src="https://img.shields.io/badge/upstream-CoderBhoid%2Fgemini--bridge-7C3AED?style=for-the-badge&logo=github" alt="Upstream" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=for-the-badge" alt="License" /></a>
    <img src="https://img.shields.io/badge/tests-324%20passing-brightgreen?style=for-the-badge" alt="Tests" />
  </p>
</div>

---

**Gemini Bridge** connects local AI coding agents and developer harnesses (OpenCode, Paseo, OpenBot, Claude Code, Cursor, Google Antigravity, Continue.dev, or any OpenAI / Anthropic SDK) to your active, signed-in browser sessions on **Google Gemini Enterprise**, **Google Gemini**, **ChatGPT**, and **Claude**.

It exposes both an **OpenAI-compatible API** (`/v1/chat/completions`) and an **Anthropic Messages API** (`/v1/messages`) on `http://localhost:8765`, handles full agent tool-call loops over webchat, keeps multiple platform tabs connected at once, redacts secrets before prompts leave your machine, and ships with an installable **PWA Control Panel** and a **Paseo Planner–Coder Relay**.

---

## What's New in This Fork

This repository builds on [Bhoid's original Gemini Bridge](https://github.com/CoderBhoid/gemini-bridge) (CLI orchestrator, Chrome MV3 extension, Human Safety Mode, native file uploads, Antigravity `/hydrogen` skill, and Android Oorty/Laya offload) and adds a substantial set of production features for agentic coding workflows:

| Area | What Was Added |
| --- | --- |
| **Google Gemini Enterprise** | Full support for `vertexaisearch.cloud.google` — Shadow DOM adapter, MAIN-world answer-data reader (`enterprise-main.js` reading `ucs-summary.answer`), per-request model switching (`gemini-enterprise-neon`, `carbon`, `hydrogen`, `argon`, `flash`, `3.1-pro`, `auto`), stale-answer protection, background-tab `BRIDGE_TICK` keep-alive, and fast-fail policy-block detection (`ucs-banned-answer` + Thai/English refusals). |
| **Anthropic Messages API** | Native `POST /v1/messages`, `POST /v1/messages/count_tokens`, and Anthropic-shaped `GET /v1/models` — works out of the box with Claude Code, Anthropic SDKs, and Anthropic-style providers (streaming SSE, `tool_use`/`tool_result`, `tool_choice`, `stop_sequences`). |
| **Multi-Tab Routing & Queues** | Keep Gemini Enterprise, Gemini, ChatGPT, and Claude tabs connected simultaneously (`lib/routing.js`). Requests route strictly by model ID with per-platform queues and visible-idle tab preference — tabs never fight over a single slot. |
| **Agent Harness Tool Loops** | Full tool-call round trip (`lib/prompt.js`, `lib/toolcalls.js`, `lib/threads.js`, `chrome-extension/markdown.js`): DOM-to-Markdown extraction preserving code fences & backslashes, multi-call parsing, schema validation with automatic self-repair retries, per-conversation thread tracking (`--thread-mode auto`), `script` vs `protocol` prompt framing, and fast single-DOM-update injection for large MCP tool lists. |
| **Secret Redaction** | Automatic redaction (`lib/redact.js`) of passwords, API keys, Bearer tokens, JWTs, PEM private keys, cloud/GitHub/Slack/Telegram tokens, and URL credentials in tool results and text attachments before reaching webchat, while leaving code identifiers and placeholders intact. |
| **Installable PWA Control Panel** | Live dashboard served at `http://localhost:8765/` (`pwa/`) with SSE status feed, prompt console, file attachment staging, activity feed, masked session indicator, and an MV3 background worker (`background.js`) with `ON`/`IDLE`/`OFF` toolbar badge and one-click tab focus/open. |
| **Paseo Planner–Coder Relay** | `npm run relay` (`scripts/relay.js`, `lib/relay.js`) automates a two-agent workflow: Gemini Enterprise plans in read-only mode (saved to `.bridge/plans/`), a fast coder agent implements in build mode, and an optional `--review` loop checks the diff and `--test` results. |
| **Docker + noVNC Headless Mode** | Always-on containerized Chromium + Xvfb + noVNC + supervisord (`deploy/`) with persistent profile (`deploy/chrome-data/`), multi-tab `BRIDGE_URLS`, optional `noVNC_PASSWORD`, and `npm run docker:reset` / `docker:test`. |
| **Background Service (macOS / Windows 11)** | `npm run service:install` runs the bridge in the background next to your own Chrome: a launchd LaunchAgent on macOS, a per-user Scheduled Task on Windows 11 (no admin, no NSSM). It starts at login, restarts after a crash, writes log files, and reads settings from an optional env file (`scripts/service/`). |
| **Automated Test Suite** | 324 unit and integration tests under `test/` (`npm test`) covering routing, Anthropic API, Enterprise adapter, markdown extraction, secret redaction, thread management, tool-call parsing/repair, and relay workflows. |

---

## Architecture

```mermaid
flowchart TD
    OpenAI[OpenAI SDK / Cursor / OpenCode / OpenBot / Antigravity] -->|POST /v1/chat/completions| CLI[Bridge Server :8765]
    Anthropic[Claude Code / Anthropic SDK] -->|POST /v1/messages| CLI
    Relay[Paseo Relay CLI] -->|preflight & Paseo agents| CLI
    Terminal[Interactive CLI] -->|gemini-bridge>| CLI
    PWA[Control Panel PWA /] -->|/api/status, /api/events, /api/prompt| CLI
    BG[Extension background.js] -->|health poll + BRIDGE_TICK| CLI

    subgraph Core [cli.js + lib/]
        Route[Multi-Tab Routing & Queues]
        Threads[Thread Store & Delta Prompts]
        Redact[Secret Redaction]
        Repair[Tool-Call Parser & Self-Repair]
    end

    CLI --- Core

    subgraph Phone [Optional: Phone System 1 via ADB :8000]
        Risk[Safety Filter /risk]
        Prune[Token Pruner /prune]
    end

    CLI <-->|Optional Offload| Phone
    CLI <-->|WebSocket ws://localhost:8765| Ext[Chrome Extension content.js + markdown.js]

    subgraph Browsers [Active Chrome Tabs / PWA]
        Ent[Gemini Enterprise + enterprise-main.js]
        Gem[Google Gemini]
        GPT[ChatGPT]
        Cla[Claude]
    end

    Ext <-->|Shadow DOM & Main World| Ent
    Ext <-->|DOM Adapter| Gem
    Ext <-->|DOM Adapter| GPT
    Ext <-->|DOM Adapter| Cla

    CLI --> Tools[Local Tools: run_command, read_file, write_file]
```

---

## Quick Start

### Prerequisites
- **Node.js 18+** (uses built-in `node:test` runner for tests)
- **Google Chrome** (or Chromium-based browser)

### 1. Clone and Install
```bash
git clone https://github.com/astrathezero/CoderBhoid-gemini-bridge.git
cd CoderBhoid-gemini-bridge
npm install
```

### 2. Load the Chrome Extension (Visible Tab Mode — Recommended)
Using a normal, visible Chrome tab is the recommended setup: it uses your genuine signed-in session, real hardware fingerprint, and standard Manifest V3 content script with zero `navigator.webdriver` automation flags.

1. Open `chrome://extensions/` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `chrome-extension/` directory.
4. Open one or more supported webchats and sign in:
   - **Gemini Enterprise**: `https://vertexaisearch.cloud.google/<…>/home/cid/<cid>`
   - **Google Gemini**: `https://gemini.google.com`
   - **ChatGPT**: `https://chatgpt.com`
   - **Claude**: `https://claude.ai`
5. Keep the browser window open (a secondary monitor or separate window works well; avoid hiding active tabs behind others for best speed).

> **Built-in Human Safety Mode (enabled by default):** Adds randomized paste jitter (1200–2400 ms), simulated pointer/mouse event sequences, a 1500 ms reading-pace pause between automated tool turns, and output capping in `tools.js` (50 lines / 2000 chars). Pass `--fast` to disable pacing delays.

### 3. Start the Bridge Server
```bash
npm start
# Or with custom options:
node cli.js --port 8765 --thread-mode auto
```

Once running:
- **Control Panel PWA**: `http://localhost:8765/`
- **OpenAI API Base URL**: `http://localhost:8765/v1`
- **Anthropic API Base URL**: `http://localhost:8765`
- **Interactive CLI**: type directly at the `gemini-bridge>` prompt

### Run the Bridge as a Background Service (macOS / Windows 11)

Instead of keeping `npm start` open in a terminal, install the bridge as a per-user service. It starts at login and restarts if it crashes. It runs next to your own Chrome, with no REPL. Stop any bridge you started by hand on the same port first: install refuses to take a port that is in use.

```bash
npm run service:install     # install + start, waits until /v1/models answers
npm run service:status      # state, pid, health check, last log lines
npm run service:restart
npm run service:logs        # follow the log
npm run service:uninstall   # remove the service (logs and env file are kept)
```

| | macOS | Windows 11 |
|---|---|---|
| Mechanism | launchd LaunchAgent `com.gemini-bridge` (`KeepAlive`, `RunAtLoad`) | Scheduled Task `GeminiBridge` at logon, hidden, no admin and no NSSM; a supervisor script restarts node after 5 s |
| Logs | `~/Library/Logs/gemini-bridge/bridge.log`, `bridge.err.log` | `%LOCALAPPDATA%\gemini-bridge\logs\bridge.log` |
| Env file (optional) | `~/.config/gemini-bridge/service.env` | `%APPDATA%\gemini-bridge\service.env` |
| Status | macOS: tested (install, restart after `kill`, uninstall) | Windows 11: written, not yet run on a Windows machine |

**Settings (env file).**
- The file holds `KEY=VALUE` lines: `PORT`, `BRIDGE_MASK_PII`, `BRIDGE_POLICY_BLOCK`, `BRIDGE_HOST` and the other variables under [Environment Variables](#environment-variables). Lines starting with `#` are ignored.
- Install creates it from [`scripts/service/service.env.example`](scripts/service/service.env.example) if it is missing, and never overwrites an existing one. The example sets `BRIDGE_TOOL_DESC_CHARS=200` and `BRIDGE_PARAM_DESC_CHARS=60` (instead of 500 and 120) to shorten the first prompt of a thread.
- The file is read each time the bridge starts. After editing it, run `npm run service:restart`.
- Set `GEMINI_BRIDGE_ENV_FILE` to use a file somewhere else.

**Good to know.**
- The macOS install records the absolute path of `node` (from `command -v node`, or `NODE_BIN`). After you switch Node versions (nvm/Homebrew), run `npm run service:install` again.
- **macOS privacy prompt:** if the repo is in OneDrive, iCloud Drive, Desktop or Documents, the first start blocks until you allow `node` to access that folder. Until you do, the logs stay empty and install times out. Allow it in the dialog, or under System Settings → Privacy & Security → Files & Folders, and the bridge comes up on its own. macOS asks again after a Node upgrade. A repo outside those folders avoids the prompt.
- **Windows:** the task runs `conhost.exe --headless` so no console window appears. If node exits, the supervisor (`run.ps1`) starts it again after 5 s; the log is rotated at 10 MB.
- The scripts live in [`scripts/service/`](scripts/service/). Docker users don't need any of this: see the next section.

### Alternative: Always-On Docker + noVNC Mode (No Desktop Browser Needed)

If you don't want to keep a Chrome window open on your desktop (or want to run Gemini Bridge 24/7 on a server), use the included **Docker + noVNC** container under [`deploy/`](deploy/README.md). It runs a real Chromium browser inside Xvfb with the extension preloaded and a persistent profile (`deploy/chrome-data/`), so you only sign in once via noVNC (`http://127.0.0.1:6080`) and close the viewer tab afterwards.

```bash
cp deploy/.env.example deploy/.env
# Edit deploy/.env to set BRIDGE_URLS (e.g. your Gemini Enterprise URL)

npm run docker:reset          # builds & starts container on 127.0.0.1:8765 & :6080
# 1. Open http://127.0.0.1:6080 in your browser and sign in once
# 2. Close the noVNC tab — the bridge & Chromium keep running in Docker
npm run docker:test           # verify /api/status, /v1/models, and a chat turn
```

See [`deploy/README.md`](deploy/README.md) for SSH tunneling, `noVNC_PASSWORD`, multi-tab `BRIDGE_URLS`, and troubleshooting.

<details>
<summary><strong>Legacy: Local Chrome Headless Script (Experimental)</strong></summary>

> **Warning:** Local `--headless` Chrome strips GPU contexts and exposes `navigator.webdriver`. Prefer **Docker + noVNC** (above) or Visible Tab Mode.

```bash
npm run headless:login
npm run headless
```
</details>

---

## Multi-Tab Routing & Gemini Enterprise Models

Multiple webchat tabs can stay connected at the same time. The requested **model ID** routes each request to its matching platform tab with its own independent queue:

| Model ID | Target Platform | Behavior |
| --- | --- | --- |
| `gemini-enterprise`, `vertex` | Gemini Enterprise | Uses whatever model is currently selected in the Enterprise tab |
| `gemini-enterprise-<variant>`, `vertex-<variant>` | Gemini Enterprise | Selects that model in `ucs-model-selector` before sending |
| `gemini-web` | Google Gemini | Routes to `gemini.google.com` tab |
| `chatgpt-web`, `gpt-*` | ChatGPT | Routes to `chatgpt.com` tab |
| `claude-web`, `claude-*`, `opus`, `sonnet`, `fable` | Claude | Routes to `claude.ai` tab (real `claude-*` IDs on `/v1/messages` fall back to the default tab if no Claude tab is open) |
| Unqualified / legacy aliases (`gemini-4-hydrogen`, `argon`, etc.) | Default tab | Uses `BRIDGE_DEFAULT_PLATFORM` if connected, else best visible/idle/recent tab |

- **No silent cross-platform fallback:** If an explicit platform has no tab open, the request fails with **HTTP 503** (and a hint URL to open). Requests never land in the wrong platform.
- **Per-platform queues:** One prompt in flight per tab — a slow tab never blocks other platforms.
- **Visible tabs preferred:** Routing picks idle visible tabs over hidden ones. If a request lands on a hidden tab, the bridge logs a warning and the background worker sends `BRIDGE_TICK` every 500 ms so throttled browser timers keep progressing.

### Gemini Enterprise Model Variants

Requesting a `gemini-enterprise-<variant>` ID automatically clicks the matching `md-menu-item` inside `ucs-model-selector` before injecting the prompt (skipped if already active). Unknown variants fail fast with the list of models available on the page, and threads are isolated per requested variant.

| Model ID | Selected in Gemini Enterprise Tab |
| --- | --- |
| `gemini-enterprise` | Current selection (no switch) |
| `gemini-enterprise-neon` | Gemini 4 Neon |
| `gemini-enterprise-carbon` | Gemini 4 Carbon |
| `gemini-enterprise-hydrogen` | Gemini 4 Hydrogen |
| `gemini-enterprise-argon` | Gemini 4 Argon |
| `gemini-enterprise-auto` | Auto |
| `gemini-enterprise-flash`, `gemini-enterprise-3.8-flash` | Gemini 3.8 Flash |
| `gemini-enterprise-3.5-flash` | Gemini 3.5 Flash |
| `gemini-enterprise-3.1-pro` | Gemini 3.1 Pro · Preview |

---

## API Usage

### OpenAI-Compatible API (`/v1/chat/completions`)

Works with Cursor, OpenCode, OpenBot, Continue.dev, Google Antigravity, and the OpenAI SDK.

- **Base URL**: `http://localhost:8765/v1`
- **API Key**: any non-empty string (e.g. `gemini-bridge`)
- **Models**: check `GET http://localhost:8765/v1/models`

```bash
curl http://localhost:8765/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-enterprise-neon",
    "messages": [{ "role": "user", "content": "Summarize this repo architecture." }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:8765/v1",
    api_key="gemini-bridge",
)

response = client.chat.completions.create(
    model="gemini-enterprise-carbon",
    messages=[{"role": "user", "content": "Write a short bash script to check disk usage."}],
)
print(response.choices[0].message.content)
```

### Anthropic Messages API (`/v1/messages`)

Clients that speak the Anthropic API go through the exact same pipeline (multi-tab routing, per-platform queues, threads, secret redaction, and tool-call self-repair).

- `POST /v1/messages` — supports system prompts (string or block array), `tools` (`input_schema`), `tool_choice`, `stop_sequences`, `tool_use`/`tool_result` history, base64 image blocks, and SSE streaming (`message_start`, `ping`, `content_block_*`, `message_delta`, `message_stop`). Server-side tools without `input_schema` (e.g. `web_search_*`) are skipped and logged.
- `POST /v1/messages/count_tokens` — returns `{ "input_tokens": <chars/4 estimate> }`.
- `GET /v1/models` and `GET /v1/models/{id}` — automatically return Anthropic format when an `anthropic-version` header is present.
- Errors use Anthropic's `{ "type": "error", "error": { "type", "message" } }` shape (`400 invalid_request_error`, `503 overloaded_error`, `500 api_error`).

**Claude Code / Anthropic SDK:**
```bash
export ANTHROPIC_BASE_URL=http://localhost:8765
export ANTHROPIC_API_KEY=gemini-bridge
```

```bash
curl http://localhost:8765/v1/messages \
  -H "x-api-key: gemini-bridge" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "gemini-enterprise-neon",
    "max_tokens": 1024,
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'
```

---

## Agent Harnesses, Threads & Secret Redaction

### Tool-Call Round Trips
Webchats have no native function-calling API, so Gemini Bridge translates tool loops cleanly in text:

1. **Prompt serialization (`lib/prompt.js`):** Formats the offered `tools` schema and conversation history (including prior assistant tool calls and tool outputs). `BRIDGE_TOOL_STYLE=auto` uses plain "local script" wording for Gemini Enterprise tabs (which avoids agent-harness refusals) and protocol wording for other platforms.
2. **Markdown extraction (`chrome-extension/markdown.js` & `enterprise-main.js`):** Reads replies directly from Gemini Enterprise's `ucs-summary.answer` data in the MAIN world (with DOM-to-Markdown fallback), keeping code fences and backslashes byte-exact and stripping internal `[[section:...]]` markers outside fences.
3. **Parsing & Self-Repair (`lib/toolcalls.js`):** Converts `` ```tool_call `` blocks into OpenAI `tool_calls` or Anthropic `tool_use` blocks. If a block has invalid JSON, an unknown tool name, or missing required arguments, the bridge asks the webchat to fix it (up to `BRIDGE_TOOL_RETRIES`, default `2`) before returning anything to the harness.
4. **Large MCP prompts:** Prompts over 40 lines / 4,000 chars are injected in a single DOM update instead of `execCommand('insertText')`, preventing tab freezes even with 90+ MCP tools. Tool and parameter descriptions are capped via `BRIDGE_TOOL_DESC_CHARS` (default `500`) and `BRIDGE_PARAM_DESC_CHARS` (default `120`).

### Conversation Threads (`--thread-mode`)
- **`auto` (default):** Maps each harness conversation to its own webchat thread (`lib/threads.js`). The first turn (or an edited/side request) opens a new chat with the full transcript; subsequent turns switch back to that chat and send **only the new messages (delta)**.
- **`new`:** Opens a fresh webchat conversation for every request.
- **`current`:** Sends everything into whichever chat is currently open.

### Secret Redaction & Policy Blocks (`lib/redact.js`)
Before any prompt reaches a webchat, the bridge redacts secrets inside tool results and attached text files, replacing values with `[REDACTED]` while preserving keys and structure:
- Sensitive keys (`password`, `secret`, `token`, `api_key`, `authorization`, `cookie`, `session`, etc.) in JSON, `.env`, YAML, and nested string literals — whole-key matched, never mangling source-code identifiers, `process.env.*`, booleans, or `<placeholder>` / `${VAR}` templates.
- `Bearer` tokens, JWTs, PEM private key blocks, AWS/Google/GitHub/OpenAI/Slack/Telegram token patterns, and passwords in `scheme://user:pass@host` URLs.
- For Gemini Enterprise only, redaction is stricter, because its DLP policy blocks the whole prompt over test fixtures: string literals compared against a sensitive name (`password === "hunter2-secret"`) and every quoted username/password value (`username: 'e2eadmin'`, `"password" => "x"`) are redacted too. `BRIDGE_REDACT_STRICT=0` turns this off, `1` applies it to every platform.
- Disable with `BRIDGE_REDACT_SECRETS=0`.
- If Gemini Enterprise still blocks a prompt (`ucs-banned-answer` / `CUSTOMER_POLICY_VIOLATION` / security-policy refusal in English or Thai), the bridge fails fast instead of waiting for a timeout. By default (`BRIDGE_POLICY_BLOCK=reply`) it reports the block to the calling agent as a normal, successful reply — OpenAI `finish_reason: "content_filter"` / Anthropic `stop_reason: "refusal"`, with an `X-Bridge-Policy-Block: content_policy` header on non-streaming responses — carrying a notice that the organization's security policy rejected the prompt (likely personal data or credentials in a tool result) and advising narrower reads or asking the user, so the agent's model can change approach instead of surfacing an opaque API failure. Set `BRIDGE_POLICY_BLOCK=error` to restore the original behaviour: the request fails with **HTTP 400** (`content_policy`). On a policy block, if non-system messages contain credential-handling lines, the bridge also resends once in a new thread with those lines withheld (`BRIDGE_POLICY_WITHHOLD=0` disables this).

**Oversized conversations (`PROMPT_TOO_LARGE`, `lib/compact.js`).** Gemini Enterprise rejects a turn when the webchat conversation grows past its maximum context size (`400 FAILED_PRECONDITION (PROMPT_TOO_LARGE)`). Instead of failing as a generic 502 the harness would retry verbatim forever, the bridge caps the conversation proactively (`BRIDGE_MAX_CONTEXT_CHARS`, default 480000 chars; `0` disables): over the limit it starts a new thread with a compacted transcript — old tool results trimmed (`BRIDGE_COMPACT_TOOL_RESULT_CHARS`, default 20000), oldest middle messages dropped with a `[gemini-bridge: N earlier messages were left out…]` note, down to `BRIDGE_COMPACT_CHARS` (default 240000). If Enterprise still rejects a prompt as too large, the bridge retries once automatically in a new thread with a compacted transcript (shrinking a failed new-thread attempt further); a second rejection fails with HTTP 400 `invalid_request_error` / `context_length_exceeded` and a "Prompt is too long…" message so harnesses stop instead of resending the same oversized request.

Thai ID and bank numbers are masked reversibly (`lib/pii.js`): standalone 13-digit Thai national/tax IDs (plain or dashed `1-1005-00123-45-6`) and Thai bank accounts (`123-4-56789-0`) are replaced with deterministic `PII_ID_…` / `PII_ACCT_…` tokens before the prompt reaches Gemini Enterprise, and restored in the model's reply so tool calls still work. This is on by default only for Gemini Enterprise; set `BRIDGE_MASK_PII=1` to force it everywhere or `BRIDGE_MASK_PII=0` to turn it off. Note that any standalone 13-digit run matches — including millisecond timestamps — which round-trip harmlessly through the same vault.

---

## Control Panel (Installable PWA)

Served on the same port as the API at **`http://localhost:8765/`** (installable from Chrome's address bar).

| Layer | Role |
| --- | --- |
| `pwa/` | Dashboard UI: live status, prompt console, file attachment, activity feed (last 60 prompts) |
| `cli.js` | HTTP/WS server, routing, queues, OpenAI & Anthropic proxies, file staging |
| `chrome-extension/` | Content scripts, MAIN-world Enterprise reader, and MV3 background worker |

- **Real Chrome session, zero cookie copying:** `content.js` runs inside your signed-in Chrome profile and reports only `signedIn` plus a masked label (e.g. `al***@example.com`). Cookies and tokens are never read or stored by the server.
- **Toolbar badge (`background.js`):** Polls `/api/status` every 60 s via `chrome.alarms` and displays **`ON`** (bridge live), **`IDLE`** (server up, no tab), or **`OFF`** (server down). Clicking the icon opens the Control Panel.
- **Optional auto-reopen:** In `chrome://extensions` → **service worker** console, run `chrome.storage.local.set({ autoReopen: true, platform: 'Gemini' })`.
- **Regenerate icons:** `npm run icons`

**Control Panel JSON/SSE routes:**
`GET /api/status` · `GET /api/events` (SSE) · `POST /api/prompt` · `POST /api/open-tab` · `GET /api/activity` · `POST /api/activity/clear`

---

## Setting Up with Paseo (via OpenCode)

[Paseo](https://paseo.dev) discovers models through its built-in **`opencode`** provider. Once you register `gemini-bridge` in OpenCode's config (`~/.config/opencode/opencode.json`), every Gemini Bridge model becomes available in Paseo as `opencode/gemini-bridge/<model-id>` (for example `opencode/gemini-bridge/gemini-enterprise-neon`) — both for direct `paseo run` agents and for `npm run relay`.

### One-Shot Setup Prompt for AI Agents

Copy and paste this prompt into any coding agent (OpenCode, Claude Code, Cursor, Codex, or a Paseo agent) to perform the entire installation and verification automatically:

> **Copy-paste this prompt into your AI agent:**
> ```text
> Set up Gemini Bridge and connect it to Paseo (via OpenCode) on this machine. Follow every step carefully and do not overwrite any existing providers or secrets in my OpenCode config:
>
> 1. Preflight checks:
>    - Verify `node -v` (requires Node.js 18+), `opencode --version`, and `paseo --version`.
>    - If `opencode` or `paseo` is missing, stop and tell me how to install the missing binary before continuing.
>
> 2. Install Gemini Bridge:
>    - Clone https://github.com/astrathezero/CoderBhoid-gemini-bridge.git (if not already present in the workspace) and run `npm install`.
>    - Run `node cli.js --test` to verify syntax and configuration.
>
> 3. Configure OpenCode (`~/.config/opencode/opencode.json`):
>    - Create `~/.config/opencode/` if it does not exist. If `opencode.json` already exists, back it up to `opencode.json.bak` and parse it cleanly; otherwise start from `{}`.
>    - Merge a `provider["gemini-bridge"]` entry (preserving all other keys and providers) with:
>      - `npm`: `"@ai-sdk/openai-compatible"`
>      - `name`: `"Gemini Web Bridge"`
>      - `options`: `{ "baseURL": "http://localhost:8765/v1", "apiKey": "gemini-bridge" }`
>      - `models` (each with `"tool_call": true` and `"limit": { "context": 200000, "output": 32000 }`):
>        - `gemini-enterprise` ("Gemini Enterprise (tab's current model)")
>        - `gemini-enterprise-neon` ("Gemini Enterprise · Gemini 4 Neon")
>        - `gemini-enterprise-carbon` ("Gemini Enterprise · Gemini 4 Carbon")
>        - `gemini-enterprise-hydrogen` ("Gemini Enterprise · Gemini 4 Hydrogen")
>        - `gemini-enterprise-argon` ("Gemini Enterprise · Gemini 4 Argon")
>        - `gemini-enterprise-auto` ("Gemini Enterprise · Auto")
>        - `gemini-web` ("Google Gemini Web")
>        - `chatgpt-web` ("ChatGPT Web")
>        - `claude-web` ("Claude Web")
>    - Validate that `~/.config/opencode/opencode.json` is valid JSON.
>
> 4. Start Gemini Bridge:
>    - Check if port 8765 is already listening (`curl -sf http://localhost:8765/api/status`).
>    - If not running, start `npm start` in the background (or in a managed terminal) from the Gemini Bridge directory and wait until `http://localhost:8765/api/status` returns HTTP 200.
>
> 5. Pause for browser extension setup (human step):
>    - Print the exact absolute path to the `chrome-extension/` folder.
>    - Ask me to:
>      a) Open `chrome://extensions/` in Google Chrome, enable **Developer mode**, click **Load unpacked**, and select that `chrome-extension/` folder (or click **Reload** if already loaded).
>      b) Open my signed-in webchat tab — e.g. Gemini Enterprise (`https://vertexaisearch.cloud.google/...`), Gemini (`https://gemini.google.com`), ChatGPT (`https://chatgpt.com`), or Claude (`https://claude.ai`) — and keep it visible.
>    - Wait for me to confirm before continuing.
>
> 6. End-to-end verification:
>    - Call `curl -s http://localhost:8765/api/status` and confirm `tabs` contains at least one connected tab with `ready: true`.
>    - Call `curl -s http://localhost:8765/v1/models` and confirm the expected model IDs are listed.
>    - Verify Paseo sees OpenCode and the new provider by running:
>      `paseo run --wait --provider opencode/gemini-bridge/gemini-enterprise "Reply with exactly: BRIDGE_OK"`
>      (or replace `gemini-enterprise` with the connected platform's model ID such as `gemini-web` / `chatgpt-web` / `claude-web`).
>    - Report the connected tab(s), available Paseo provider/model IDs, and the test result.
> ```

### Manual Step-by-Step Setup (Paseo + OpenCode)

#### Prerequisites
- **Node.js 18+** (`node -v`)
- **Google Chrome** with an active signed-in session on your target webchat
- **OpenCode CLI** installed (`opencode --version`)
- **Paseo** installed and daemon running (`paseo --version`), with the `opencode` provider enabled

#### Step 1: Clone, Install, and Start Gemini Bridge
```bash
git clone https://github.com/astrathezero/CoderBhoid-gemini-bridge.git
cd CoderBhoid-gemini-bridge
npm install
node cli.js --test
npm start
```
Confirm the server is up:
```bash
curl -s http://localhost:8765/api/status
```

#### Step 2: Load the Chrome Extension & Connect a Webchat Tab
1. Open `chrome://extensions/` in Google Chrome and turn on **Developer mode**.
2. Click **Load unpacked** and select `CoderBhoid-gemini-bridge/chrome-extension/`.
3. Open your signed-in webchat tab (for example Gemini Enterprise at `https://vertexaisearch.cloud.google/<…>/home/cid/<cid>`) and keep it visible in its own window for full speed.
4. Confirm the tab is attached:
   ```bash
   curl -s http://localhost:8765/api/status | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.tabs)"
   ```

#### Step 3: Register `gemini-bridge` in OpenCode
Add (merge) the `gemini-bridge` entry under `"provider"` in **`~/.config/opencode/opencode.json`**:

```json
{
  "provider": {
    "gemini-bridge": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Gemini Web Bridge",
      "options": {
        "baseURL": "http://localhost:8765/v1",
        "apiKey": "gemini-bridge"
      },
      "models": {
        "gemini-enterprise": {
          "name": "Gemini Enterprise (tab's current model)",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-enterprise-neon": {
          "name": "Gemini Enterprise · Gemini 4 Neon",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-enterprise-carbon": {
          "name": "Gemini Enterprise · Gemini 4 Carbon",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-enterprise-hydrogen": {
          "name": "Gemini Enterprise · Gemini 4 Hydrogen",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-enterprise-argon": {
          "name": "Gemini Enterprise · Gemini 4 Argon",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-enterprise-auto": {
          "name": "Gemini Enterprise · Auto",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "gemini-web": {
          "name": "Google Gemini Web",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "chatgpt-web": {
          "name": "ChatGPT Web",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        },
        "claude-web": {
          "name": "Claude Web",
          "tool_call": true,
          "limit": { "context": 200000, "output": 32000 }
        }
      }
    }
  }
}
```

> **Note:** Keep your existing `"provider"` entries in `opencode.json` — only add/update the `"gemini-bridge"` block. Setting `"tool_call": true` is required so OpenCode/Paseo sends tool schemas through the bridge.

#### Step 4: Verify Through Paseo
Run a quick smoke test via Paseo (replace the model ID if you are using a different tab/variant):

```bash
# Using Gemini Enterprise (auto-selects Gemini 4 Neon in the tab)
paseo run --wait --provider opencode/gemini-bridge/gemini-enterprise-neon "Reply with exactly: BRIDGE_OK"

# Using read-only plan mode
paseo run --wait --provider opencode/gemini-bridge/gemini-enterprise-carbon --mode plan "Summarize the architecture of this repo"
```

#### Troubleshooting Paseo Integration
| Symptom | Cause & Fix |
| --- | --- |
| `HTTP 503: no Gemini Enterprise tab connected` | Bridge is running, but no matching Chrome tab is attached. Open the target webchat URL and reload the extension in `chrome://extensions/`. |
| Paseo does not list `gemini-bridge/*` models | Check `~/.config/opencode/opencode.json` for JSON syntax errors (`node -e "JSON.parse(require('fs').readFileSync(process.env.HOME+'/.config/opencode/opencode.json','utf8'))"`) and confirm Paseo's `opencode` provider is available. |
| Agent responds without calling tools | Ensure `"tool_call": true` is set on every model entry in `opencode.json`. |
| Very slow responses on Enterprise | Chrome throttles hidden tabs. Keep the Gemini Enterprise tab visible (ideally in its own window). |

---

## Relay: Planner–Coder Workflow with Paseo

`npm run relay` automates the hand-off between two [Paseo](https://paseo.dev) agents:
1. **Planner** (default: Gemini Enterprise through this bridge, in read-only `plan` mode) inspects the repo and writes a plan, saved to `.bridge/plans/<timestamp>.md`.
2. **Coder** (default: a fast coding model in `build` mode) implements the approved plan.
3. **Review loop (optional `--review`):** The planner reviews the `git diff` (and `--test` output) and sends fixes back to the coder until `APPROVED` or `--rounds` is reached.

```bash
# Plan only (read-only)
npm run relay -- "add a --json flag to the status command" --plan-only

# Plan with a specific Gemini Enterprise variant, then auto-approve coding
npm run relay -- "fix the flaky upload test" --planner opencode/gemini-bridge/gemini-enterprise-carbon --yes

# Full run with automated test & review loop
npm run relay -- "add dark mode" --review --rounds 2 --test "npm test"
```

| Flag | Default | Description |
| --- | --- | --- |
| `--cwd <dir>` | current directory | Target repository directory |
| `--planner <provider/model>` | `opencode/gemini-bridge/gemini-enterprise` | Planner agent (read-only plan mode) |
| `--coder <provider/model>` | `opencode/opencode-go/muse-ember-1.1-free` | Coder agent (build mode) |
| `--bridge <url>` | `http://localhost:8765` | Bridge URL for `/api/status` preflight |
| `--yes` | off | Skip interactive plan approval |
| `--plan-only` | off | Stop after saving and printing the plan |
| `--review` | off | Run planner diff-review loop after coding |
| `--rounds <n>` | `1` | Max review rounds with `--review` |
| `--timeout <dur>` | `15m` | Paseo `--wait-timeout` per agent run |
| `--test "<cmd>"` | — | Command run in `--cwd` before each review |

---

## Native File & Binary Uploads

Attach local PDFs, images, spreadsheets, archives, or code files directly to active webchat sessions:

- **Interactive CLI:** `gemini-bridge> /upload ./report.pdf Summarize the key findings`
- **HTTP upload:** `curl -F "file=@./photo.png" "http://localhost:8765/upload?prompt=Describe+this"` (or stage via `POST /v1/files` / `POST /upload`)
- **OpenAI API:** Pass `extra_body={"files": ["/path/to/data.csv"]}` or standard multimodal `image_url` data URLs
- **Anthropic API:** Pass base64 `image` content blocks in `messages`
- **Control Panel PWA:** Attach files directly in the web console

---

## Additional Integrations

### Google Antigravity SDK & `/hydrogen` Skill
- Ready-to-run `LocalOpenAIAgentConfig` example in [`examples/antigravity_agent.py`](examples/antigravity_agent.py).
- Bundled `/hydrogen` slash command skill in [`skills/hydrogen/`](skills/hydrogen/) (`cp -r skills/hydrogen/* ~/.gemini/config/skills/hydrogen/`).

### Android Pocket Server Offload (Oorty / Laya)
Optionally offload System 1 log pruning (`/prune`) and destructive-command risk gating (`/risk`) to an Android phone running [Oorty](https://github.com/Sednium-Technologies/OORTY) (Laya server on port `8000`) or Termux (`bash phone-bridge/termux_setup.sh`), bridged via USB with `bash phone-bridge/adb_connect.sh`. If no phone server is reachable, the bridge bypasses it with zero delay.

---

## CLI Flags & Environment Variables

### CLI Flags (`node cli.js [options]`)
| Flag | Default | Description |
| --- | --- | --- |
| `-p, --port <number>` | `8765` | HTTP proxy, PWA, and WebSocket server port |
| `--safe` | enabled | Enable humanized pacing and jitter delays |
| `--fast` | off | Disable safety pacing delays |
| `--thread-mode <mode>` | `auto` | Conversation mapping: `auto`, `new`, or `current` |
| `--no-repl` | off | Disable the interactive CLI prompt (for Docker / daemons) |
| `-t, --test` | — | Verify syntax/config and exit |
| `-h, --help` | — | Show CLI help |

### Environment Variables
| Variable | Default | Description |
| --- | --- | --- |
| `PORT` / `WS_PORT` | `8765` | Server port (overridden by `--port`) |
| `BRIDGE_HOST` / `HOST` | _(all)_ | Bind interface (e.g. `0.0.0.0` in Docker) |
| `BRIDGE_NO_REPL` | `0` | Set `1` to disable interactive CLI prompt (same as `--no-repl`) |
| `BRIDGE_DEFAULT_PLATFORM` | _(unset)_ | Default tab for unqualified model IDs (`Gemini`, `Gemini Enterprise`, `ChatGPT`, `Claude`) |
| `BRIDGE_THREAD_MODE` | `auto` | Same as `--thread-mode` (`auto`, `new`, `current`) |
| `BRIDGE_MAX_CONTEXT_CHARS` | `480000` | Conversation chars over which the bridge proactively starts a new thread with a compacted transcript instead of continuing the oversized webchat conversation (`0` disables the proactive cap) |
| `BRIDGE_COMPACT_CHARS` | `240000` | Target size of a compacted transcript after exceeding the context limit or a `PROMPT_TOO_LARGE` rejection |
| `BRIDGE_COMPACT_TOOL_RESULT_CHARS` | `20000` | Max chars kept from older tool results when compacting a transcript |
| `BRIDGE_TOOL_STYLE` | `auto` | Tool-call prompt wording: `auto` (`script` for Enterprise, `protocol` for others), `script`, or `protocol` |
| `BRIDGE_TOOL_RETRIES` | `2` | Self-repair attempts for malformed tool calls |
| `BRIDGE_TAB_WAIT_MS` | `10000` | Wait time for target tab to (re)connect before HTTP 503 |
| `BRIDGE_START_TIMEOUT_MS` | `60000` | Timeout waiting for webchat to start answering |
| `BRIDGE_MAX_GENERATION_MS` | `600000` | Max wait for one complete answer (10 min for thinking models) |
| `BRIDGE_TOOL_DESC_CHARS` | `500` | Max chars per tool description in prompt (`0` = full) |
| `BRIDGE_PARAM_DESC_CHARS` | `120` | Max chars per parameter description in prompt (`0` = full) |
| `BRIDGE_REDACT_SECRETS` | `1` (on) | Redact secrets in tool results/attachments (`0` disables) |
| `BRIDGE_REDACT_STRICT` | on for Enterprise | Also redact literals compared to sensitive names and all username/password values in tool results (`0` off, `1` all platforms; old name `BRIDGE_REDACT_COMPARISONS`) |
| `BRIDGE_POLICY_BLOCK` | `reply` | Gemini Enterprise policy blocks: `reply` reports them to the agent as a normal `content_filter`/`refusal` reply, `error` fails with HTTP 400 `content_policy` |
| `BRIDGE_MAX_PARALLEL` | `0` (one per tab) | Most prompts in flight per platform at once (`1` = one at a time) |
| `BRIDGE_USAGE_LOG` | `.bridge/usage.jsonl` | Per-request token usage log, one JSON line each (`0` disables) |
| `BRIDGE_BLOCKED_DIR` | `.bridge/blocked` | One text file per prompt a policy blocked, as sent (redacted and PII-masked), newest 200 kept (`0` disables) |
| `BRIDGE_POLICY_RETRY` | on | Resend once when Gemini Enterprise blocks what is likely the model's own reply (the block arrives only after a full generation); `0` disables |
| `BRIDGE_POLICY_WITHHOLD` | `1` | On a policy block, resend once in a new thread with lines about credentials (client secret, refresh/access token, API key, password, private key, `.env`) in non-system messages replaced by `[ซ่อนโค้ดส่วนที่เกี่ยวกับรหัส/กุญแจ]` (`0` disables) |
| `BRIDGE_POLICY_RETRY_MIN_MS` | `10000` | How long after sending a block must arrive to count as a reply block (faster blocks are the prompt itself and are not retried) |
| `BRIDGE_THREADS_FILE` | `.bridge/threads.json` | Saved conversation threads restored after a restart, so continuations send only the delta (`0` disables) |
| `BRIDGE_BUSY_WAIT_MS` | `180000` | How long a request waits for a busy tab (`tab_busy`) to free up before failing (`0` fails fast) |
| `BRIDGE_QUOTA_COOLDOWN_MS` | `1800000` | After a Gemini Enterprise daily-quota error (HTTP 429 `quota_exceeded`), refuse new requests for this many ms without typing into the page (`0` = off) |
| `BRIDGE_SUGGESTIONS` | `question` | Gemini Enterprise follow-up chips after an answer: `question` (default, a `question` tool call when the harness offers one), `text` (plain list appended to the reply), or `off` |
| `BRIDGE_SUGGESTIONS_WAIT_MS` | `2500` | How long to wait for the follow-up chips to render after an answer (clamped to `0`–`10000` ms) |
| `PHONE_ENDPOINT` | `http://localhost:8000` | Optional Oorty/Laya phone offload URL |
| `PASEO_BIN` | `paseo` | Paseo executable path used by `npm run relay` |
| `GEMINI_BRIDGE_ENV_FILE` | `~/.config/gemini-bridge/service.env` (macOS), `%APPDATA%\gemini-bridge\service.env` (Windows) | Env file the background service loads at each start |
| `NODE_BIN` | `command -v node` | macOS `service:install` only: the node binary the LaunchAgent runs |

### Follow-up suggestions

After an answer, Gemini Enterprise shows clickable follow-up chips (“คำแนะนำ”). The extension reads them from the latest answer's shadow DOM, and the bridge carries them to the harness: when the request offers a `question` tool (with a `questions` parameter, as in opencode/Paseo), the reply ends with a synthesized `question` tool call so the harness shows buttons; otherwise the chips are appended to the reply as a plain-text list. Set `BRIDGE_SUGGESTIONS=text` to always use the text list, or `off` to ignore the chips. The same machinery answers a quota cooldown: while blocked, a `question` tool gets a “Reset & retry now / Keep waiting” button instead of a 429, and picking reset clears the cooldown and resends the original request.

---

## API & WebSocket Reference

### HTTP Endpoints
- `GET /` — Installable Control Panel PWA
- `GET /v1/models`, `GET /v1/models/{id}` — Active models & variants (OpenAI shape, or Anthropic shape with `anthropic-version` header)
- `POST /v1/chat/completions` — OpenAI Chat Completions (tools, streaming SSE, `usage`, `X-Bridge-Thread` header)
- `POST /v1/messages` — Anthropic Messages API (tools, streaming SSE, Anthropic error shapes)
- `POST /v1/messages/count_tokens` — Token-count estimate (`chars / 4`)
- `GET /v1/usage` — Token totals since start, overall and per platform/model

### Parallel requests

Open the same webchat (e.g. Gemini Enterprise) in several Chrome tabs and requests run side by side, one per tab:

- Each request leases one tab for its whole run (main prompt and tool-call fix prompts) and releases it at the end; when every tab is busy, requests wait in arrival order.
- Each harness session keeps its own webchat conversation (by URL). A conversation is locked while a request writes into it, so two requests never type into the same chat; a conversation is continued in the tab already showing it when possible.
- A tab that reports busy (e.g. you are typing in it) is skipped and the request retried on another tab.
- Requests fall back to one at a time when `--thread-mode current` is set or a tab runs an older extension without tab ids (reload the extension after updating).
- Keep each tab visible (its own window) for full speed; hidden tabs are throttled by Chrome.

### Token usage

Webchats report no token counts, so every number is an estimate (`chars / 4`). Each request records:

| Field | Meaning |
|---|---|
| `input_tokens` | Transcript tokens neither cached nor cache-written |
| `cache_read_input_tokens` | Transcript the webchat already held when the bridge continued a thread (sent as a delta, not again) |
| `cache_creation_input_tokens` | Transcript sent to open a new thread the bridge will continue later |
| `output_tokens` | Reply tokens, tool-call fix replies included |
| `sent_tokens` | What actually went to the webchat, fix prompts included |

The three input fields add up to the full transcript. Responses carry them in the API's own shape: Anthropic `usage` (also in the streaming `message_delta`), and OpenAI `usage.prompt_tokens_details.cached_tokens`. Every request is appended to `BRIDGE_USAGE_LOG`; in Docker it lands in `deploy/bridge-data/usage.jsonl`. Failed requests and quota events are logged too, and `npm run usage` summarises them by day and by quota window.
- `POST /upload`, `POST /v1/files` — Stage or immediately send file attachments
- `GET /api/status`, `GET /api/events`, `POST /api/prompt`, `POST /api/open-tab`, `GET /api/activity`, `POST /api/activity/clear` — Control Panel API

### WebSocket (`ws://localhost:8765`)
| Message | Direction | Purpose |
| --- | --- | --- |
| `HELLO` | Browser → CLI | Reports platform, model, URL, visibility/focus state, and `capabilities` (`threads`, `prompt-ids`) |
| `STATUS` | Browser → CLI | Model switch notifications, visibility updates, and extension log lines |
| `PROMPT` | CLI → Browser | `{ id, text, files, thread, desiredModel?, startTimeoutMs, maxWaitMs }` |
| `RESPONSE` | Browser → CLI | `{ id, text, url, model }` — finished markdown reply, conversation URL, and active model |
| `ERROR` | Browser → CLI | `{ id, message, code? }` — send failure, timeout, or `content_policy` block |

---

## Project Structure & Testing

```text
├── cli.js                    # HTTP/WebSocket server, OpenAI & Anthropic proxy, interactive CLI
├── tools.js                  # Local CLI tool runner (run_command, read_file, write_file)
├── lib/
│   ├── anthropic.js          # Anthropic Messages API translator & SSE serializer
│   ├── prompt.js             # Prompt builder (script & protocol styles, delta prompts)
│   ├── redact.js             # Secret redaction engine
│   ├── relay.js              # Paseo planner–coder relay logic
│   ├── routing.js            # Multi-tab router & Gemini Enterprise variant parser
│   ├── threads.js            # Conversation-to-webchat thread store
│   └── toolcalls.js          # Tool-call parser, validator & self-repair
├── chrome-extension/         # MV3 extension (manifest.json, background.js, content.js, markdown.js, enterprise-main.js)
├── deploy/                   # Always-on Docker + noVNC headless container (Dockerfile, compose, scripts)
├── pwa/                      # Installable Control Panel server & static assets
├── scripts/                  # relay.js, make-pwa-icons.js, ask_hydrogen.py
│   └── service/              # Background service: launch.js, macos/ (launchd), windows/ (Scheduled Task)
├── test/                     # 324 unit & integration tests (node:test)
├── phone-bridge/             # Optional Android Termux / ADB offload scripts
├── skills/hydrogen/          # Google Antigravity /hydrogen skill
└── examples/                 # Antigravity SDK integration example
```

Run the full test suite:
```bash
npm test
```

---

## Credits & Attribution

- **Original Project & Creator:** **Bhoid** ([@CoderBhoid](https://github.com/CoderBhoid) · [bhoid.sednium.com](https://bhoid.sednium.com) · `bhoid@sednium.com`) — creator of the original [**CoderBhoid/gemini-bridge**](https://github.com/CoderBhoid/gemini-bridge), which established the WebSocket webchat bridge, Chrome extension architecture, Human Safety Mode, file attachment simulation, Antigravity integration, and Android Oorty/Laya offload.
- **Fork Maintainer & Extensions:** **AstraTheZero** ([@astrathezero](https://github.com/astrathezero)) — [astrathezero/CoderBhoid-gemini-bridge](https://github.com/astrathezero/CoderBhoid-gemini-bridge) (Gemini Enterprise support, Anthropic Messages API, multi-tab routing, agent tool-call round trips, secret redaction, PWA Control Panel, Paseo relay, and test suite).

---

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md) v2.1.

---

## Disclaimer & Terms of Service

- **Educational & Research Use:** Gemini Bridge is an independent developer tool for exploring browser DOM adapters and local agent workflows, provided for educational and personal testing purposes.
- **Third-Party Terms of Service:** Automating webchat interfaces may conflict with the Terms of Service of Google (Gemini / Vertex AI Search), OpenAI (ChatGPT), or Anthropic (Claude). Use carries inherent risks including rate limits, CAPTCHAs, or account restrictions.
- **No Affiliation:** Not affiliated with, endorsed by, or supported by Google, OpenAI, or Anthropic.
- **Limitation of Liability:** Provided "as is" without warranty of any kind. You use this software entirely at your own risk.

---

## License

Licensed under the **MIT License** — see [LICENSE](LICENSE).

Original work Copyright (c) 2026 **Bhoid (CoderBhoid)**. Fork modifications Copyright (c) 2026 **AstraTheZero**.
