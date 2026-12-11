<div align="center">
  <h1>Gemini Bridge</h1>
  <p><strong>Universal Webchat Harness and OpenAI Proxy for Local Developer Agents</strong></p>
  <p>Developer: <strong>Bhoid</strong> (<a href="https://github.com/CoderBhoid">@CoderBhoid</a> · <a href="https://bhoid.sednium.com">bhoid.sednium.com</a>)</p>
  <p>
    <a href="https://github.com/CoderBhoid/gemini-bridge"><img src="https://img.shields.io/badge/version-1.0.0-EC5E27?style=for-the-badge" alt="Version" /></a>
    <a href="https://github.com/CoderBhoid/gemini-bridge/stargazers"><img src="https://img.shields.io/badge/stars-give%20a%20star-yellow?style=for-the-badge&logo=github" alt="GitHub Stars" /></a>
    <a href="https://bhoid.sednium.com"><img src="https://img.shields.io/badge/website-bhoid.sednium.com-7C3AED?style=for-the-badge" alt="Website" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=for-the-badge" alt="License" /></a>
    <a href="mailto:bhoid@sednium.com"><img src="https://img.shields.io/badge/contact-bhoid%40sednium.com-blue?style=for-the-badge" alt="Contact Email" /></a>
  </p>
</div>

---

Gemini Bridge connects local coding agents to active browser sessions on Google Gemini, ChatGPT, and Claude. It lets you use web interfaces directly from your terminal or IDE, executes local developer tools (`run_command`, `read_file`, `write_file`), and exposes a local OpenAI-compatible API on `http://localhost:8765/v1`.

You can also use your Android phone as a **Pocket Server running Laya for System 1 models**. Laya runs on-device via [Oorty](https://github.com/Sednium-Technologies/OORTY) ([APK releases](https://github.com/Sednium-Technologies/OORTY/releases)) or standalone Termux to handle fast-path gating, safety checks, and token reducing before prompts ever reach your cloud webchat session.

---

## 🛡️ Visible Browser Tab Mode (Recommended for Account Safety)

Running Gemini Bridge with a normal, visible Chrome tab is the **strongly recommended setup** for zero ban risk and complete peace of mind.

### Why visible tab mode protects your account
1. **Authentic browser session**: Uses your regular logged-in Google, OpenAI, or Anthropic account session with standard cookies and security tokens.
2. **Real hardware fingerprint**: Runs with your genuine graphics card driver, authentic Canvas rendering, WebGL context, audio stack, and genuine screen resolution.
3. **Legitimate extension runtime**: Executes as a standard Manifest V3 content script inside Chrome, indistinguishable from normal extension activity (like Grammarly or Vimium).
4. **Zero automation flags**: Avoids all `navigator.webdriver` flags, automated testing attributes, and headless browser markers that anti-bot services (Cloudflare, reCAPTCHA Enterprise, Arkose) look for.

### Why you should keep Chrome open
For maximum safety, keep Chrome running with your webchat tab open. You do not need to actively watch it—it can sit on a secondary monitor or in a background workspace while you code. Keeping the window alive ensures the browser maintains active render frames and authentic user presence.

### Built-in Human Safety Mode
Safety Mode is enabled by default across both the CLI orchestrator and Chrome extension:
- **Randomized paste jitter**: Waits a random delay between 1200ms and 2400ms before sending text to the chat input (never 0ms instant submissions).
- **Simulated pointer events**: Dispatches full `pointerdown`, `mousedown`, `pointerup`, `mouseup`, and `click` sequences with simulated client coordinates instead of raw programmatic clicks.
- **Reading pace pause**: Enforces a 1500ms human reading pace pause before sending subsequent automated tool prompts.
- **Token flood protection**: Restricts tool outputs in `tools.js` to 50 lines and 2000 characters so rolling token buckets do not exhaust.

---

## What It Does

- **Works with any model selected in the web app**: You choose the model in the UI (like **Gemini 4 Hydrogen (Low / Medium / High)**, **Argon**, **GPT-6.1 Sol**, **GPT-6 Astra**, **Fable 5.5 / 5.1**, or **Claude Opus 5.5**), and the bridge uses it dynamically.
- **First-class Google Antigravity SDK & PWA support**: Use `LocalOpenAIAgentConfig` to run agentic loops powered by Gemini 4 Hydrogen in your standalone Gemini Chrome PWA or browser tab.
- **Universal webchat support**: One Chrome extension works across `gemini.google.com`, `vertexaisearch.cloud.google` (Google Gemini Enterprise), `chatgpt.com`, and `claude.ai`.
- **OpenAI-compatible server**: Drop `http://localhost:8765/v1` into Cursor, Antigravity, OpenClaude, Continue.dev, or the Python OpenAI SDK.
- **Autonomous terminal loop**: Run commands and edits through the `gemini-bridge>` CLI with markdown tool blocks.
- **Local tool runner**: Executes shell commands, reads file slices, and writes files safely on your local disk with output limits.
- **Headless background daemon**: Run Chrome invisibly in RAM without an open browser window cluttering your desktop.
- **Android Pocket Server offload**: Turn your Android phone into a pocket server running Laya for fast-path System 1 token reduction and safety gating.

---

## Tech Stack

- **CLI Server**: Node.js HTTP and WebSocket (`ws`) server exposing `/v1/chat/completions` and `/v1/models`.
- **Browser Extension**: Manifest V3 content script running DOM adapters for Gemini, ChatGPT, and Claude, plus a background service worker that watches bridge health.
- **Control Panel**: installable PWA served by the same Node process at `/`, with an SSE status feed and a prompt console.
- **Tool Engine**: Local child process runner and atomic file system utilities.
- **Phone Microservice**: Lightweight Node.js server running in Termux over ADB reverse.

---

## Architecture

```mermaid
flowchart TD
    Client[Cursor / Google Antigravity / Python SDK] -->|POST /v1/chat/completions| CLI[CLI Orchestrator :8765]
    Terminal[Terminal User] -->|Prompt| CLI
    PWA[Control Panel PWA /] -->|/api/status, /api/prompt| CLI
    Ext2[Extension background.js] -->|health poll every 60s| CLI

    subgraph Phone [Phone System 1 via ADB :8000]
        Risk[Safety Filter /risk]
        Prune[Token Pruner /prune]
    end

    CLI <-->|Optional Check| Phone
    CLI <-->|WebSocket ws://localhost:8765| Ext[Chrome Extension content.js]

    subgraph Browsers [Active Visible Chrome Tab or PWA]
        Gemini[Google Gemini / PWA (Gemini 4 Hydrogen)]
        ChatGPT[ChatGPT]
        Claude[Claude]
    end

    Ext <-->|DOM Adapter| Gemini
    Ext <-->|DOM Adapter| ChatGPT
    Ext <-->|DOM Adapter| Claude

    CLI --> Tools[Local Tools: run_command, read_file, write_file]
```

---

## Control Panel (Installable PWA)

The bridge ships a small dashboard served by the same process, on the same port as the OpenAI proxy:

```bash
npm start
# then open http://localhost:8765/
```

Chrome shows an install icon in the address bar. Installing gives it its own window, an icon, and an offline app shell.

**Division of labour**

| Layer | Role |
| --- | --- |
| `pwa/` dashboard | The screen: status, console, activity feed, attachments |
| `cli.js` | The worker: queue, OpenAI proxy, file staging, state |
| `chrome-extension/` | The hands: drives the signed-in Gemini/ChatGPT/Claude tab |

**What the panel does**

- Live bridge state over server-sent events (`/api/events`), no polling loop in your head
- **Console**: send a prompt straight to the webchat tab and read the answer, with timing
- **Attach**: hand a file to the tab through the same staging path as `/upload`
- **Activity**: the last 60 prompts that came from the SDK, `/upload`, a WebSocket client, or the console
- Shows `GET /v1/models`-style platform and model, safety mode, uptime, queue depth, staged files

**API used by the panel** (plain JSON, same origin)

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/status` | GET | bridge state snapshot |
| `/api/events` | GET | SSE stream: `status` events every 2s |
| `/api/prompt` | POST | `{ "text": "...", "files": [...] }` → `{ text, elapsedMs }` |
| `/api/open-tab` | POST | ask the extension to focus or open the webchat tab |
| `/api/activity` | GET | recent activity, newest first |
| `/api/activity/clear` | POST | empty the feed |

Prompts are serialized: the extension answers one at a time, so every caller (SDK, upload, WebSocket, panel) now takes a turn instead of overwriting the pending response.

**Session: it uses the real Chrome profile**

The panel does not copy Gemini cookies — it cannot, and it does not need to. Cookies for `gemini.google.com` are HttpOnly and scoped to that origin, so a page on `localhost:8765` can never read them, and embedding the webchat in an iframe is blocked by `X-Frame-Options` / CSP.

What the bridge does instead:

- `content.js` runs inside the tab, in the signed-in Chrome profile, so every prompt goes through that real session.
- The tab reports `signedIn` plus a masked account label (`al***@example.com`) every few seconds. The panel shows it in the **Session** row and never stores cookies, tokens, or the full address.
- The extension background worker keeps a WebSocket to `cli.js`, so **Open webchat tab** focuses the existing Gemini tab or opens one in the same profile — same login, no second sign-in. The button is greyed out until the worker connects.

If you point the bridge at a different profile (`--user-data-dir`), that profile has its own cookies: sign in there once and the panel reports that account instead.


**Background worker in the extension**

`chrome-extension/background.js` is an MV3 service worker that keeps an eye on the server even when no webchat tab is open:

- wakes on a `chrome.alarms` tick every 60 seconds and calls `/api/status`
- paints the toolbar badge: **ON** (bridge live), **IDLE** (server up, no webchat tab), **OFF** (server down)
- clicking the icon opens the control panel
- optional: reopen the webchat tab when it was closed (off by default, 5 minute cooldown)

To enable auto-reopen, open `chrome://extensions`, click **service worker** on Gemini Bridge, and run:

```js
chrome.storage.local.set({ autoReopen: true, platform: 'Gemini' });
```

After editing the extension, press **Reload** on `chrome://extensions`. The content script and the panel keep working the same way; only the badge and the auto-reopen toggle are new.

**Regenerating icons**

```bash
node scripts/make-pwa-icons.js
```

---

## Quick Start

### 🤖 One-Click Setup Prompt for Coding Agents (Cursor / Antigravity / Claude Code / Windsurf)
If you use an AI coding assistant, paste this prompt into your agent to set up the safe, visible tab mode and verify everything automatically:

> **Copy-paste this prompt into your AI agent:**
> ```text
> Set up Gemini Bridge as my local OpenAI-compatible provider with maximum account safety:
> 1. Clone https://github.com/CoderBhoid/gemini-bridge into my workspace and run `npm install`.
> 2. Start the bridge service in the background with safety mode enabled: `npm start` (or `node cli.js --safe`) listening on port 8765.
> 3. Ask me which webchat interface I want to use:
>    - Google Gemini (Browser tab or installed Chrome PWA with Gemini 4 Hydrogen Low / Medium / High, or Argon)
>    - ChatGPT (chatgpt.com with GPT-6.1 Sol / GPT-6 Astra)
>    - Claude (claude.ai with Claude Opus 5.5 / Sonnet)
> 4. Instruct me to:
>    - Load the unpacked extension from `chrome-extension/` in Chrome at `chrome://extensions`.
>    - Open my chosen webchat or PWA, and pick ANY model I prefer in that interface.
>    - Keep the browser/PWA window open (on a secondary monitor or background workspace) for 100% account safety and zero ban risk.
> 5. Wait for me to open the interface, then query `http://localhost:8765/v1/models` to confirm the extension has attached (badge turns green: "● Agent Bridge: Ready") and detect the active model (e.g. `gemini-4-hydrogen` or `gemini-web`).
> 6. Configure this agent / workspace to use base URL `http://localhost:8765/v1` (API key: `gemini-bridge`), send a test completion to verify, and confirm when ready.
> 7. (Optional - For Google Antigravity users): Install the `/hydrogen` slash command by copying `skills/hydrogen` to `~/.gemini/config/skills/hydrogen` so I can query Hydrogen on demand anytime with `/hydrogen <prompt>`.
> ```

---

### Manual Setup

### 1. Install Dependencies
```bash
git clone https://github.com/CoderBhoid/gemini-bridge.git
cd gemini-bridge
npm install
```

### 2. Choose How to Run the Browser

#### Method A: Visible Tab Mode (Strongly Recommended for Account Safety)
This is the default and safest method. It uses your real Chrome window with genuine session tokens and zero headless flags.
1. Open Google Chrome and go to `chrome://extensions/`.
2. Turn on **Developer mode** in the top right corner.
3. Click **Load unpacked** and select the `chrome-extension/` directory.
4. Open [Gemini](https://gemini.google.com), [Gemini Enterprise](https://vertexaisearch.cloud.google), [ChatGPT](https://chatgpt.com), or [Claude](https://claude.ai) in a tab and select your preferred model.
5. Keep this Chrome window open while coding (you can move it to a secondary monitor or background desktop workspace).
6. The floating badge in the bottom-left will turn green: `Agent Bridge: Ready [Platform: Model | Safe Mode]`.

#### Method B: Headless Background Mode (Experimental / Higher Risk)
> ⚠️ **Warning**: Headless mode strips GPU contexts and sets automation indicators (`navigator.webdriver`) that can trigger CAPTCHAs, bot challenges, or account flags. For daily development on your personal account, use Method A (Visible Tab Mode) above.

If you understand the risks and want to run Chrome in the background without open windows:
1. Run one-time setup to log into your account:
   ```bash
   npm run headless:login
   # Or: ./launch-headless.sh --login https://gemini.google.com
   ```
2. Close the browser window once logged in.
3. Start the headless background daemon anytime:
   ```bash
   npm run headless
   ```
   Chrome will run silently in the background, attach to the bridge, and process agent prompts.

### 3. Connect Android Phone via Oorty (Pocket Server Laya Offload)
To prevent token exhaustion and stop webchat rate limits from dying early:
1. Download and install **[Oorty Mobile](https://github.com/Sednium-Technologies/OORTY/releases)** (APK available from the [Sednium-Technologies/OORTY](https://github.com/Sednium-Technologies/OORTY) repository) on your Android device. Oorty acts as an on-device model supervisor and pocket server.
2. Inside Oorty, enable the **Laya server** on port 8000.
   *(Alternatively, if you don't have the Oorty app, run the bundled script in Termux: `bash phone-bridge/termux_setup.sh`)*.
3. Connect your phone via USB and run:
   ```bash
   bash phone-bridge/adb_connect.sh
   ```
   This establishes a zero-latency reverse proxy on port 8000 (`localhost:8000`).
4. **System 1 Token Reducing**: Laya runs as a local on-device filter on your phone:
   - **Output Pruning (`/prune`)**: Automatically trims verbose build logs and repetitive terminal lines before they get sent to the webchat, preserving up to 90% of your input tokens.
   - **Destructive Command Risk Gate (`/risk`)**: Checks commands locally for dangerous shell operations before execution.
   *If the phone or Oorty is not running, Gemini Bridge gracefully bypasses offload with zero delay.*

### 4. Start the Agent Loop
```bash
npm start
```
Enter your goal at the `gemini-bridge>` prompt:
```
gemini-bridge> inspect package.json and add a test script
```

---

## Client Integration

Gemini Bridge exposes an OpenAI-compatible API at `http://localhost:8765/v1`.

### Cursor / Antigravity / Continue.dev
- **Base URL**: `http://localhost:8765/v1`
- **API Key**: Any placeholder (e.g. `sk-gemini-bridge`)
- **Model**: Any model active in your webchat tab (detected dynamically via `/v1/models`), or `gemini-web`

### Python OpenAI Client
```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:8765/v1",
    api_key="gemini-bridge"
)

response = client.chat.completions.create(
    model="argon",
    messages=[{"role": "user", "content": "Write a short bash script to check disk usage."}]
)
print(response.choices[0].message.content)
```

---

## Using with OpenBot / multiple tabs

OpenBot (and any other OpenAI-compatible harness) can use several webchat tabs at once. The requested **model id routes the request to that platform's tab** — tabs no longer fight over a single "active" slot, and a request never lands in the wrong chat.

- **Provider**: base URL `http://localhost:8765/v1`, any API key (e.g. `gemini-bridge`).
- **Routing ids**: `gemini-enterprise` → the Gemini Enterprise tab, `claude-web` → Claude, `chatgpt-web` → ChatGPT, `gemini-web` → the Gemini tab. `GET /v1/models` lists exactly the ids whose tabs are currently connected (plus the legacy aliases such as `gemini-4-hydrogen`, which keep working).
- **Default platform**: ids that name no platform (`gemini-4-hydrogen`, `hydrogen`, `argon`, anything unknown) go to the default tab: `BRIDGE_DEFAULT_PLATFORM` when a tab for it is connected (e.g. `BRIDGE_DEFAULT_PLATFORM="Gemini Enterprise" npm start`), else the most recently used or focused tab, else any connected tab. The bridge's own CLI agent loop always uses the default tab.
- **Missing tab**: if the named platform has no tab open, the request fails with HTTP 503 (`no Gemini Enterprise tab connected; open https://vertexaisearch.cloud.google/<…>/home/cid/<cid> …`) — it never silently falls back to another platform.
- **Queues are per platform**: one prompt in flight per tab, so a slow tab does not block the others.
- **Tool-call wording**: `BRIDGE_TOOL_STYLE` selects the prompt style (`auto` by default, or forced `protocol`/`script`); `auto` uses the plain "my local script" wording for Gemini Enterprise tabs and the protocol wording for the others — the chosen style shows in the bridge log and in `/api/status` in-flight prompts.
- `GET /api/status` lists every connected tab under `tabs` (platform, model, url without query string, `focused`, `visibilityState`, `inFlight`), with the top-level fields still describing the default tab for the PWA.
- **Hidden tabs are slow**: browsers throttle timers in background tabs, so routing prefers a visible tab and the bridge warns (`target tab is hidden; keep the Gemini Enterprise tab visible (own window) for full speed`) when a prompt still lands in a hidden one — keep the tab you route to visible, ideally in its own window.

### Gemini Enterprise model ids

A `gemini-enterprise-<variant>` model id (also `vertex-<variant>`) routes to the Gemini Enterprise tab **and selects that model in the tab before the prompt is sent** — the extension clicks the matching `md-menu-item` in `ucs-model-selector` (already selected: no click) and reports the new model. An unknown variant fails the request with the list of models the page offers; a prompt is never sent under a different model silently. Switching the variant starts a fresh webchat conversation (threads are keyed by the requested model, never mixed), and the server console logs the pick per request, e.g. `model: Gemini 4 Neon (requested neon)`.

| Model id | Model selected in the Enterprise tab |
| :--- | :--- |
| `gemini-enterprise` | No change (whatever the tab has selected) |
| `gemini-enterprise-neon` | Gemini 4 Neon |
| `gemini-enterprise-carbon` | Gemini 4 Carbon |
| `gemini-enterprise-hydrogen` | Gemini 4 Hydrogen |
| `gemini-enterprise-argon` | Gemini 4 Argon |
| `gemini-enterprise-auto` | Auto |
| `gemini-enterprise-flash`, `gemini-enterprise-3.8-flash` | Gemini 3.8 Flash |
| `gemini-enterprise-3.5-flash` | Gemini 3.5 Flash |
| `gemini-enterprise-3.1-pro` | Gemini 3.1 Pro · Preview |

`GET /v1/models` (OpenAI shape, and Anthropic shape with an `anthropic-version` header) lists `gemini-enterprise-neon`, `gemini-enterprise-carbon`, `gemini-enterprise-hydrogen`, `gemini-enterprise-argon`, and `gemini-enterprise-auto` alongside the plain `gemini-enterprise` id.

**OpenAI API:**

```bash
curl http://localhost:8765/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-enterprise-carbon",
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'
```

```python
response = client.chat.completions.create(
    model="gemini-enterprise-neon",  # selects Gemini 4 Neon in the tab first
    messages=[{"role": "user", "content": "Write a short bash script to check disk usage."}]
)
```

**Anthropic API** (same ids, `/v1/messages`):

```bash
curl http://localhost:8765/v1/messages \
  -H "x-api-key: anything" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "gemini-enterprise-neon",
    "max_tokens": 1024,
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'
```

**Paseo / opencode** (provider/model naming, as in the relay below):

```bash
# opencode through Paseo, planner on Gemini 4 Carbon:
paseo run --wait --provider opencode/gemini-bridge/gemini-enterprise-carbon "plan the migration"

# relay planner on a named variant:
npm run relay -- "add a --json flag" --planner opencode/gemini-bridge/gemini-enterprise-neon --plan-only
```

---

## Anthropic API style

Clients that speak the Anthropic API work too, through the same pipeline (routing, per-platform queues, threads, the tool-call repair loop) as `/v1/chat/completions`:

- `POST /v1/messages` — Anthropic Messages request/response, including `tool_use`/`tool_result` history, `tools` with `input_schema`, `tool_choice`, `stop_sequences`, system prompts (string or text-block array) and SSE streaming (`message_start`, `ping`, `content_block_*`, `message_delta`, `message_stop`). Server-side Anthropic tools with no `input_schema` (e.g. `web_search_*`, `bash_*`, `text_editor_*`) are ignored and logged; the `x-api-key`, `authorization`, `anthropic-version` and `anthropic-beta` headers are accepted and ignored.
- `POST /v1/messages/count_tokens` — `{input_tokens}`, a rough chars/4 estimate (the same estimate used for `usage.input_tokens`).
- `GET /v1/models` and `GET /v1/models/{id}` — answer in Anthropic shape when the request carries an `anthropic-version` header, and keep the OpenAI shape otherwise.
- Errors use the Anthropic shape (`{type:"error", error:{type, message}}`): `400 invalid_request_error`, `503 overloaded_error` when the tab a model names is not connected, `500 api_error` otherwise.

**Model ids** route exactly like the OpenAI endpoint (`gemini-enterprise`, `gemini-enterprise-neon`, `claude-web`, … — Enterprise variant ids select that model in the tab, see "Gemini Enterprise model ids" above). Real Anthropic ids (`claude-*`, which Anthropic clients send by default) go to the Claude tab when one is connected and otherwise to the default tab rather than failing — the bridge log line says which tab served the request.

### Claude Code and other Anthropic clients

```bash
export ANTHROPIC_BASE_URL=http://localhost:8765
export ANTHROPIC_API_KEY=anything
# then run your Anthropic-SDK / Claude Code client with model gemini-enterprise
```

```bash
curl http://localhost:8765/v1/messages \
  -H "x-api-key: anything" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "gemini-enterprise",
    "max_tokens": 1024,
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'
```

### OpenBot with an Anthropic-style provider

In OpenBot, add a provider set to **Anthropic** style with base URL `http://localhost:8765`, any API key (`anything` works), and model `gemini-enterprise` (or `claude-web` for the Claude tab). Tool calls come back as Anthropic `tool_use` blocks and `stop_reason: "tool_use"`, exactly as an Anthropic provider would return them.

---

## 📎 Native File and Binary Upload (Simulated Attachments)

Gemini Bridge supports **native file attachments** directly into active webchat sessions (Gemini, ChatGPT, Claude) exactly like clicking the attach/upload button in the browser:

### 1. Interactive CLI Terminal (`gemini-bridge>`)
Upload any local binary file, PDF, image, spreadsheet, or code file directly from the terminal prompt:
```bash
# Upload a file with custom prompt
gemini-bridge> /upload /path/to/financial_report.pdf Summarize the key findings from this PDF

# Or attach an image or data file
gemini-bridge> /upload ./diagram.png What architecture is depicted here?
```

### 2. HTTP Upload Endpoints
Upload files via `curl` or HTTP requests:
```bash
# Upload and stage a file (OpenAI-compatible /v1/files or /upload)
curl -F "file=@./document.pdf" http://localhost:8765/upload

# Upload and immediately send to the active webchat with a prompt:
curl -F "file=@./photo.png" "http://localhost:8765/upload?prompt=Describe+this+image"
```

### 3. OpenAI / Antigravity API (`/v1/chat/completions`)
Pass file paths, data URLs, or binary objects directly in your completions payload:
```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8765/v1", api_key="gemini-bridge")

# Using top-level files array:
response = client.chat.completions.create(
    model="gemini-4-hydrogen",
    messages=[{"role": "user", "content": "Please analyze this attached document."}],
    extra_body={"files": ["/path/to/local/data.csv"]}
)

# Or standard multimodal image_url:
response = client.chat.completions.create(
    model="gemini-4-hydrogen",
    messages=[
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "What is in this image?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}
            ]
        }
    ]
)
```

### 4. CLI Python Helper (`query_hydrogen.py`)
```bash
python3 skills/hydrogen/scripts/query_hydrogen.py --file path/to/document.pdf "Summarize this PDF"
```

### Supported File Types
- **Documents & Text**: `.pdf`, `.txt`, `.md`, `.csv`, `.tsv`, `.rtf`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.ppt`, `.pptx`
- **Images**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`
- **Code & Data**: `.json`, `.xml`, `.yaml`, `.py`, `.js`, `.ts`, `.html`, `.css`, `.sh`, `.sql`, etc.
- **Archives & Media**: `.zip`, `.tar`, `.gz`, `.mp3`, `.wav`, `.mp4`

---

## Using Gemini 4 Hydrogen with Google Antigravity & PWAs

Gemini Bridge provides first-class support for **Gemini 4 Hydrogen** and the **Google Antigravity SDK** (`google-antigravity`), allowing you to harness Google's frontier Hydrogen model for autonomous developer workflows straight from your personal web session or standalone Chrome Progressive Web App (PWA).

### 1. Running Gemini 4 Hydrogen in the Gemini Chrome PWA

For a distraction-free, dedicated agent environment, run Gemini as an installed Chrome PWA:

1. In Google Chrome, navigate to [gemini.google.com](https://gemini.google.com).
2. Install Gemini as a PWA:
   - Click the **Install** icon in the Chrome address bar, or
   - Click the three-dot menu (**⋮**) → **Save and share** → **Install page as app...** (or **Install Google Gemini**).
3. In the standalone PWA window, select **Gemini 4 Hydrogen** (choose between **Hydrogen Low**, **Hydrogen Medium**, or **Hydrogen High** depending on your reasoning depth requirement).
4. The Gemini Bridge extension automatically attaches to the PWA window. The floating badge in the bottom-left updates to:
   ```text
   Agent Bridge: Ready [Gemini: Hydrogen Medium | Safe Mode]
   ```
5. Keep the PWA window open (or minimized to a secondary workspace) to maintain active session presence without headless automation flags.

### 2. Connecting Google Antigravity via `LocalOpenAIAgentConfig`

Google Antigravity connects directly to Gemini Bridge on `http://localhost:8765/v1` using its built-in `LocalOpenAIAgentConfig`.

A complete, ready-to-run script is provided in [`examples/antigravity_agent.py`](examples/antigravity_agent.py).

#### Prerequisites
```bash
pip install google-antigravity
```

#### Quick Integration Example
```python
import asyncio
from google.antigravity import Agent
from google.antigravity.connections.local.local_openai_connection_config import (
    LocalOpenAIAgentConfig,
)
from google.antigravity.hooks import policy

async def main():
    # Connect Antigravity to Gemini Bridge running on localhost:8765
    # The .lightweight() preset trims system prompts and scopes tools for webchat
    config = (
        LocalOpenAIAgentConfig(
            model="gemini-4-hydrogen",
            base_url="http://localhost:8765/v1",
            api_key="gemini-bridge",
            workspaces=["."],
            policies=[policy.allow_all()],
        )
        .lightweight()
    )

    async with Agent(config) as agent:
        response = await agent.chat("Analyze package.json and propose performance optimizations.")
        async for token in response:
            print(token, end="", flush=True)

if __name__ == "__main__":
    asyncio.run(main())
```

### 3. Separation of Concerns: Antigravity Policies vs. PWA Inference

When paired with Gemini Bridge, the system cleanly separates reasoning from local execution:

- **Google Antigravity SDK (Local Host & Workspace):**
  - Manages the agent loop, workspace isolation, and state machine.
  - Enforces local file, shell, and security policies (e.g., `policy.allow_all()` or workspace root constraints).
  - Executes local tools, reads files, and runs shell commands safely on your local machine.

- **Gemini 4 Hydrogen in Gemini PWA (Inference Engine):**
  - Handles reasoning, code comprehension, and tool call generation.
  - Generates streaming responses with frontier Hydrogen reasoning capabilities.
  - Leverages your authentic Google account session with zero headless browser markers or ban risk.

- **Context Optimization via `.lightweight()`:**
  - Calling `.lightweight()` on `LocalOpenAIAgentConfig` strips redundant system instruction bloat and focuses the tool catalog.
  - This preserves webchat rolling context limits and ensures long multi-turn sessions remain fast and responsive.

### 4. Interactive Antigravity Slash Command (`/hydrogen`)

Gemini Bridge includes a pre-built Antigravity skill in `skills/hydrogen/` that gives you a native `/hydrogen` slash command inside the Antigravity chat window:

1. Install the skill:
   ```bash
   mkdir -p ~/.gemini/config/skills/hydrogen
   cp -r skills/hydrogen/* ~/.gemini/config/skills/hydrogen/
   ```
2. In your Antigravity chat canvas, type:
   ```text
   /hydrogen what's the cleanest way to implement this in Rust?
   ```
3. Antigravity will route your query to your active Gemini PWA, retrieve Hydrogen's response, and display it directly in the chat window.

---

## Managing Token Limits and Quotas

If you notice message limits ending quickly during long agent runs:

1. **Understand Context Accumulation**: In webchat interfaces, each turn retains previous message history. A 10-turn conversation with large terminal outputs can send over 40,000 tokens on every turn.
2. **Reset Threads for New Tasks**: Open a fresh chat session for a new task rather than letting one thread grow indefinitely.
3. **Use Fast Models for Tool Execution**: Select lighter, fast models for repetitive terminal loops. Switch to **Argon**, **GPT-6.1 Sol**, or **Fable 5.5** when you need heavy architecture planning.
4. **Oorty Laya Offload**: Turning on the Laya server from Oorty on your phone automatically prunes verbose logs before they reach the webchat.

---

## Agent Harnesses and Tool Calls

Agent harnesses (OpenBot, Antigravity, Continue, any OpenAI SDK loop) can send `tools` to `/v1/chat/completions`. The webchat has no native function calling, so the bridge does it in text:

1. **Request in.** The bridge writes the tool list and a short protocol into the prompt and asks the model to reply with ```` ```tool_call ```` blocks holding `{"name": ..., "arguments": {...}}`. Earlier assistant tool calls and `role: "tool"` results from the history are written back in the same form, with the tool name and call id.
2. **Reply out.** The extension reads the reply from the page's DOM as markdown, so code blocks keep their exact text (backslashes in Windows paths included). The bridge turns each `tool_call` block into an OpenAI `tool_calls` entry (several blocks give several calls) and returns `finish_reason: "tool_calls"`.
3. **Self-repair.** If a block is not valid JSON, names a tool the harness did not offer, or misses a required argument, the bridge sends the problem back to the webchat and asks for the call again (up to `BRIDGE_TOOL_RETRIES`, default 2) before the harness sees anything.

### One webchat conversation per harness conversation

The OpenAI API is stateless: a harness resends the whole history every turn. A webchat conversation keeps everything it has already seen. With `--thread-mode auto` (the default) the bridge remembers which webchat conversation answered which history:

- **First turn, or a request that does not continue a known conversation** (a side request such as "write a title", an edited or compacted history): the extension opens a **new chat** and the bridge sends the full transcript.
- **Next turn of a known conversation**: the extension switches back to that chat (sidebar link, or a page load to its URL) and the bridge sends **only the new messages**, usually the tool results.

`--thread-mode new` opens a new chat for every request and always sends the full transcript. `--thread-mode current` types everything into whatever chat is open (the behaviour before threads). An extension build without thread support is treated as `current`.

| Setting | Default | Meaning |
| :--- | :--- | :--- |
| `--thread-mode` / `BRIDGE_THREAD_MODE` | `auto` | `auto`, `new` or `current` (see above) |
| `BRIDGE_DEFAULT_PLATFORM` | _(unset)_ | Default tab for model ids that name no platform: `Gemini`, `Gemini Enterprise`, `ChatGPT` or `Claude` (see "Using with OpenBot / multiple tabs") |
| `BRIDGE_TAB_WAIT_MS` | `10000` | How long a request waits for its target tab to (re)connect before failing with 503 |
| `BRIDGE_TOOL_RETRIES` | `2` | Times the bridge asks the webchat to fix an unusable tool call |
| `BRIDGE_TOOL_STYLE` | `auto` | Prompt wording for tool calls: `auto` (script wording for Gemini Enterprise, protocol wording for the other platforms), or forced `protocol` / `script` |
| `BRIDGE_START_TIMEOUT_MS` | `60000` | Error out if the webchat has not started answering by then |
| `BRIDGE_MAX_GENERATION_MS` | `600000` | Error out if one answer takes longer (thinking models can take minutes) |
| `BRIDGE_TOOL_DESC_CHARS` | `500` | Cap per tool description in the prompt (`0` sends the full text) |
| `BRIDGE_PARAM_DESC_CHARS` | `120` | Cap per parameter description in tool schemas (`0` = full) |
| `BRIDGE_REDACT_SECRETS` | on | Redact secrets in tool results/attachments before they reach the webchat (`0` disables) |

Harnesses with MCP servers can send a hundred tools; the first prompt of a conversation then runs to tens of thousands of characters. The extension writes long prompts into the input box in one DOM update (typing them with `execCommand` froze the tab for minutes), and the bridge logs the size of every prompt it sends. If a webchat refuses a prompt that long, turn off MCP servers the agent does not need in the harness, or lower `BRIDGE_TOOL_DESC_CHARS`.

Failures come back as HTTP errors (`502` from the page, `503` not connected, `504` timeout), never as the previous reply. Streaming requests get their headers at once and a keepalive comment every 10 s while the webchat works.

### Secret redaction

Tool results (and textual attachments) can carry file contents with logins and keys in them — for example a project doc with a plaintext `"password"` — and those must never reach the webchat: Gemini Enterprise refuses the whole prompt with a security-policy violation. Before a prompt is sent, the bridge therefore replaces secret values in tool results and attached text files with `[REDACTED]`, keeping the key and structure. Covered: JSON/`KEY=value`/YAML pairs for sensitive keys (`password`, `secret`, `token`, `api_key`, `authorization`, `cookie`, `session`, …), `Bearer` tokens, JWTs, PEM private keys, and the usual AWS/Google/GitHub/OpenAI/Slack/Telegram token shapes, plus passwords in `https://user:pass@host` URLs. Placeholders such as `<token>` or `${VAR}` are left alone. Each request that redacted something logs `[Bridge] redacted N secret(s)`; set `BRIDGE_REDACT_SECRETS=0` to turn redaction off.

If Gemini Enterprise still answers with its security-policy refusal (remaining credentials or personal data in the prompt), the bridge does not return that text as a reply: both APIs answer with an HTTP `400` error of type `content_policy` explaining that the prompt was blocked by the Gemini Enterprise security policy, likely because tool output contained credentials or personal data.

---

## Relay: Enterprise plans, a coder agent implements (Paseo)

`npm run relay` automates the hand-off between two [Paseo](https://paseo.dev) agents: the planner (Gemini Enterprise through this bridge, in read-only plan mode) reads the project and writes a plan, you approve it, and the coder agent (a fast coding model) implements it. With `--review`, the planner then reviews the diff — and the test result, if you pass one — and sends fixes back to the coder until it approves or the rounds run out.

```bash
npm run relay -- "<task, any language>" [options]
```

A gemini-bridge planner first checks `GET /api/status` on the bridge and fails clearly when the server is down or no Gemini Enterprise tab is connected. The plan is saved to `.bridge/plans/<timestamp>.md` in the project (and `.bridge/` is added to `.gitignore`) before anything is sent to the coder. Paseo is invoked with argument arrays only — never a shell string — and the binary comes from `$PASEO_BIN` (default `paseo`). Ctrl-C stops the running agent with `paseo stop`.

| Flag | Default | Meaning |
| :--- | :--- | :--- |
| `--cwd <dir>` | current directory | Project the agents work in |
| `--planner <provider/model>` | `opencode/gemini-bridge/gemini-enterprise` | Planner agent (plan mode, read-only) |
| `--coder <provider/model>` | `opencode/opencode-go/muse-ember-1.1-free` | Coder agent (build mode, edits files) |
| `--bridge <url>` | `http://localhost:8765` | Bridge base URL for the `/api/status` preflight |
| `--yes` | off | Send the plan to the coder without asking |
| `--plan-only` | off | Stop after saving and printing the plan |
| `--review` | off | Planner reviews the diff after coding; `CHANGES` sends fixes to the coder |
| `--rounds <n>` | `1` | Maximum review rounds with `--review` |
| `--timeout <dur>` | `15m` | Paseo `--wait-timeout` for each run |
| `--test "<cmd>"` | — | Command run in `--cwd` before each review; its exit code and tail output go to the planner |

Examples:

```bash
# Plan only: Gemini Enterprise reads the project and writes the plan; nothing is coded yet
npm run relay -- "add a --json flag to the status command" --plan-only

# Full run: plan, then the coder implements it without asking first
npm run relay -- "fix the flaky upload test" --yes

# With review loop and tests: the planner checks the diff (and npm test) and sends fixes back
npm run relay -- "add dark mode" --review --rounds 2 --test "npm test"
```

The run ends with a summary: planner and coder agent ids, the reviewer verdict, changed files (`git status --short`), and the plan path. Inspect either agent any time with `paseo logs <id>` or `paseo attach <id>`.

---

## API & Protocol Reference

### Endpoints

- `GET /v1/models`: Lists active browser models and standard aliases. With an `anthropic-version` header the list (and `GET /v1/models/{id}`) uses the Anthropic model shape instead.
- `POST /v1/chat/completions`: OpenAI chat completions with `tools`, `tool_choice`, streaming SSE (`stream_options.include_usage` supported) and estimated `usage`. On non-streaming replies the `X-Bridge-Thread` header says whether the request opened a `new` chat, continued one (`continue`) or used the open one (`current`).
- `POST /v1/messages`: Anthropic Messages API (see "Anthropic API style" above), with streaming SSE, `tool_use`/`tool_result` and Anthropic-shaped errors.
- `POST /v1/messages/count_tokens`: Anthropic-style token-count estimate (`{input_tokens}`, chars/4).
- `WS ws://localhost:8765`: Bi-directional bridge socket used by the browser extension.

### WebSocket Messages

| Message | Origin | Purpose |
| :--- | :--- | :--- |
| `HELLO` | Browser → CLI | Reports platform, model, URL and `capabilities` (`threads`, `prompt-ids`) on connection. |
| `STATUS` | Browser → CLI | Fires when you switch models in the web UI; also carries extension log lines. |
| `PROMPT` | CLI → Browser | `{ id, text, files, thread: { mode: "new" \| "continue" \| "current", url }, desiredModel?, startTimeoutMs, maxWaitMs }`: opens or switches the chat, selects `desiredModel` in a Gemini Enterprise tab when one was requested (`gemini-enterprise-carbon` → `"carbon"`), injects the prompt and submits it. |
| `RESPONSE` | Browser → CLI | `{ id, text, url, model }`: the finished reply as markdown, the conversation URL it lives at, and the model the tab is now on. |
| `ERROR` | Browser → CLI | `{ id, message }`: the prompt could not be sent, never started, or ran past its time limit. |

---

## Support & Community

If Gemini Bridge helps your workflow or research, give the project a star on GitHub! It helps other developers find the project.

- **Star the Repo**: [GitHub Repository](https://github.com/CoderBhoid/gemini-bridge)
- **Report Bugs**: Open an issue on GitHub or email `bhoid@sednium.com`.
- **Contributions**: Pull requests for new webchat DOM adapters or tools are welcome.

---

## Authors & Credits

- **Developer**: **Bhoid** ([@CoderBhoid](https://github.com/CoderBhoid) · [bhoid.sednium.com](https://bhoid.sednium.com))
- **Contact & Support**: [bhoid@sednium.com](mailto:bhoid@sednium.com)

---

## Code of Conduct

This project is governed by the [Contributor Covenant](CODE_OF_CONDUCT.md), version 2.1. By participating, you agree to uphold this standard. Report any issues to [bhoid@sednium.com](mailto:bhoid@sednium.com).

---

## ⚠️ Disclaimer & Terms of Service

- **Educational & Research Use**: Gemini Bridge is an independent developer experiment exploring browser DOM adapters and local agent workflows. It is provided strictly for educational and personal testing purposes.
- **Third-Party Terms of Service**: Automating web chat interfaces may violate or conflict with the Terms of Service of Google (Gemini), OpenAI (ChatGPT), or Anthropic (Claude), which typically require using their official developer APIs for programmatic access. Using automation on web accounts carries inherent risks, including rate limits, CAPTCHA challenges, or account restrictions.
- **No Affiliation**: This project is not affiliated, endorsed, sponsored, or supported by Google, OpenAI, Anthropic, or any of their subsidiaries. All trademarks, service marks, and brand names belong to their respective owners.
- **Limitation of Liability**: This tool is provided "as is" without warranty of any kind. The author(s) and contributor(s) are not responsible or liable for any account actions, bans, service disruptions, or ToS violations resulting from the use of this project. You use this software entirely at your own discretion and risk.

---

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for the full license text.

Copyright (c) 2026 **Bhoid (CoderBhoid)**.
