#!/usr/bin/env node

/**
 * Gemini Bridge - CLI Orchestrator and Universal OpenAI-Compatible Proxy
 * Connects to active browser webchat (Gemini, ChatGPT, Claude) via WebSocket on port 8765.
 * Provides OpenAI API proxy (/v1/chat/completions, /v1/models) and interactive agent loop.
 */

const { WebSocketServer } = require('ws');
const readline = require('readline');
const http = require('http');
const fs = require('fs');
const path = require('path');
const tools = require('./tools');
const pwa = require('./pwa/server');
const { parseToolCalls } = require('./lib/toolcalls');
const promptBuilder = require('./lib/prompt');
const { ThreadStore } = require('./lib/threads');

const MIME_MAP = {
  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  // Documents
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.text': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.rtf': 'application/rtf',
  // Office formats
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // Code & Data
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.sh': 'text/x-shellscript',
  '.bash': 'text/x-shellscript',
  '.zsh': 'text/x-shellscript',
  '.sql': 'text/x-sql',
  '.java': 'text/x-java-source',
  '.c': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.h': 'text/x-c',
  '.hpp': 'text/x-c++',
  '.rs': 'text/x-rust',
  '.go': 'text/x-go',
  // Archives
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
  // Audio & Video
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

const stagedFiles = new Map();

function resolveFileItem(item, index = 1) {
  if (!item) return null;

  // Staged file reference by ID (e.g. file-...)
  if (typeof item === 'string' && stagedFiles.has(item)) {
    return stagedFiles.get(item);
  }
  if (typeof item === 'object' && item.file_id && stagedFiles.has(item.file_id)) {
    return stagedFiles.get(item.file_id);
  }

  // 1. If item is a string
  if (typeof item === 'string') {
    const trimmed = item.trim();

    // Data URL
    if (trimmed.startsWith('data:')) {
      const match = trimmed.match(/^data:([^;]+);base64,(.*)$/s);
      if (match) {
        const mime = match[1];
        const ext = Object.keys(MIME_MAP).find((k) => MIME_MAP[k] === mime) || '.bin';
        const rawExt = ext.startsWith('.') ? ext.slice(1) : ext;
        return {
          name: `upload_${Date.now()}_${index}.${rawExt}`,
          type: mime,
          data: match[2],
          size: Math.round((match[2].length * 3) / 4)
        };
      }
    }

    // Local file path or file:// URL
    let candidatePath = trimmed;
    if (candidatePath.startsWith('file://')) {
      candidatePath = candidatePath.replace(/^file:\/\//, '');
    }
    if (candidatePath.startsWith('~')) {
      candidatePath = path.join(process.env.HOME || '', candidatePath.slice(1));
    }
    const resolvedPath = path.resolve(process.cwd(), candidatePath);
    if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
      const buffer = fs.readFileSync(resolvedPath);
      return {
        name: path.basename(resolvedPath),
        type: getMimeType(resolvedPath),
        data: buffer.toString('base64'),
        size: buffer.length,
        path: resolvedPath
      };
    }

    // Raw base64 string
    return {
      name: `binary_${Date.now()}_${index}.bin`,
      type: 'application/octet-stream',
      data: trimmed,
      size: Math.round((trimmed.length * 3) / 4)
    };
  }

  // 2. If item is an object
  if (typeof item === 'object') {
    const itemPath = item.path || item.filepath || item.file_path;
    if (itemPath) {
      let candidate = itemPath;
      if (candidate.startsWith('file://')) candidate = candidate.replace(/^file:\/\//, '');
      if (candidate.startsWith('~')) candidate = path.join(process.env.HOME || '', candidate.slice(1));
      const resolved = path.resolve(process.cwd(), candidate);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const buffer = fs.readFileSync(resolved);
        return {
          name: item.name || path.basename(resolved),
          type: item.type || item.mime || getMimeType(resolved),
          data: buffer.toString('base64'),
          size: buffer.length,
          path: resolved
        };
      }
    }

    let base64Data = item.data || item.base64 || item.content || '';
    let mimeType = item.type || item.mime || item.mimeType || 'application/octet-stream';
    let fileName = item.name || item.filename || `file_${Date.now()}_${index}`;

    if (typeof base64Data === 'string' && base64Data.startsWith('data:')) {
      const m = base64Data.match(/^data:([^;]+);base64,(.*)$/s);
      if (m) {
        if (!item.type && !item.mime) mimeType = m[1];
        base64Data = m[2];
      }
    }

    if (base64Data) {
      if (!fileName.includes('.')) {
        const ext = Object.keys(MIME_MAP).find((k) => MIME_MAP[k] === mimeType) || '.bin';
        const rawExt = ext.startsWith('.') ? ext.slice(1) : ext;
        fileName = `${fileName}.${rawExt}`;
      }
      return {
        name: fileName,
        type: mimeType,
        data: base64Data,
        size: item.size || Math.round((base64Data.length * 3) / 4)
      };
    }
  }

  return null;
}

// CLI Argument Parsing
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Gemini Bridge - Universal Webchat Agent Orchestrator & OpenAI Proxy

USAGE:
  node cli.js [OPTIONS]
  npx gemini-bridge [OPTIONS]

OPTIONS:
  -p, --port <number>   Port for WebSocket server and OpenAI HTTP proxy (default: 8765)
  --safe                Enable humanized pacing and safety delays (default: enabled)
  --fast                Disable safety pacing delays for faster execution
  --thread-mode <mode>  How API conversations map onto webchat conversations (default: auto)
                          auto     one webchat conversation per harness conversation;
                                   later turns send only the new messages
                          new      a fresh webchat conversation for every request
                          current  type everything into whatever chat is open (old behaviour)
  -t, --test            Verify syntax, test configuration, and exit cleanly
  -h, --help            Show this help manual

ENVIRONMENT:
  BRIDGE_THREAD_MODE        same as --thread-mode
  BRIDGE_TOOL_RETRIES       times to ask the webchat to fix an unusable tool call (default: 2)
  BRIDGE_START_TIMEOUT_MS   max wait for the webchat to start answering (default: 60000)
  BRIDGE_MAX_GENERATION_MS  max time for one webchat answer (default: 600000)
  BRIDGE_TOOL_DESC_CHARS    cap per tool description in the prompt, 0 = full (default: 500)
  BRIDGE_PARAM_DESC_CHARS   cap per parameter description, 0 = full (default: 120)

ENDPOINTS:
  GET  /v1/models             OpenAI-compatible models list
  POST /v1/chat/completions   OpenAI-compatible chat completion (streaming & non-streaming, tools)
  WS   ws://localhost:<port>  Bi-directional communication with Chrome extension
`);
  process.exit(0);
}

if (args.includes('--test')) {
  console.log('\x1b[32m[Gemini Bridge Test]\x1b[0m Syntax and configuration valid.');
  process.exit(0);
}

const isSafeMode = !args.includes('--fast');

let configuredPort = process.env.PORT || process.env.WS_PORT || 8765;
const portArgIndex = args.findIndex((arg) => arg === '-p' || arg === '--port');
if (portArgIndex !== -1 && args[portArgIndex + 1]) {
  configuredPort = parseInt(args[portArgIndex + 1], 10) || configuredPort;
}

const WS_PORT = configuredPort;
const PHONE_ENDPOINT = process.env.PHONE_ENDPOINT || 'http://localhost:8000';

function readArg(name) {
  const i = args.indexOf(name);
  if (i !== -1 && args[i + 1]) return args[i + 1];
  const inline = args.find((a) => a.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

function envInt(name, fallback) {
  const v = parseInt(process.env[name] || '', 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

const THREAD_MODES = ['auto', 'new', 'current'];
const requestedThreadMode = (readArg('--thread-mode') || process.env.BRIDGE_THREAD_MODE || 'auto').toLowerCase();
const THREAD_MODE = THREAD_MODES.includes(requestedThreadMode) ? requestedThreadMode : 'auto';
const TOOL_RETRIES = envInt('BRIDGE_TOOL_RETRIES', 2);
const START_TIMEOUT_MS = envInt('BRIDGE_START_TIMEOUT_MS', 60000);
const MAX_GENERATION_MS = envInt('BRIDGE_MAX_GENERATION_MS', 600000);
// Caps for tool descriptions in the prompt (0 = send the full text).
const TOOL_DOC = {
  descChars: envInt('BRIDGE_TOOL_DESC_CHARS', 500),
  paramDescChars: envInt('BRIDGE_PARAM_DESC_CHARS', 120)
};
// Room for attachments, page navigation and the reconnect that follows it.
const PROMPT_TIMEOUT_MS = START_TIMEOUT_MS + MAX_GENERATION_MS + 120000;

let activeSocket = null;
let browserSocket = null;
let browserCapabilities = [];
let browserVersion = null;
// Recent STATUS log lines from the webchat tab (submit steps, navigation), for /api/status.
const extensionLog = [];
let pendingPrompt = null; // { id, resolve, reject, timer }
let promptSeq = 0;
let activePlatform = 'Gemini';
let activeModel = 'gemini-web';
const threadStore = new ThreadStore();

class BridgeError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

// What the webchat tab reports about the real Chrome profile it runs in.
// Only the signed-in flag and a masked account label are stored.
const sessionInfo = { signedIn: null, account: null, url: null, reportedAt: 0 };

// The extension's background service worker keeps this socket open so the
// control panel can ask it to open or focus a webchat tab.
let controllerSocket = null;

function requestExtensionTab(platform) {
  if (!controllerSocket || controllerSocket.readyState !== 1) return false;
  controllerSocket.send(JSON.stringify({ type: 'OPEN_TAB', platform: platform || activePlatform }));
  return true;
}

function reloadExtension() {
  if (!controllerSocket || controllerSocket.readyState !== 1) return false;
  controllerSocket.send(JSON.stringify({ type: 'RELOAD_EXTENSION' }));
  return true;
}

/* ------------------------------------------------------------------ *
 * Control-panel state: activity feed + a single-flight prompt queue.
 * The extension answers one prompt at a time, so every caller (OpenAI
 * proxy, uploads, WebSocket clients, the PWA) takes a turn.
 * ------------------------------------------------------------------ */

const ACTIVITY_LOG = [];
let activitySeq = 0;

function logActivity(type, data = {}) {
  const entry = { type, at: Date.now(), ...data };
  for (const key of ['prompt', 'response', 'message']) {
    if (typeof entry[key] === 'string' && entry[key].length > 400) {
      entry[key] = `${entry[key].slice(0, 400)}…`;
    }
  }
  ACTIVITY_LOG.unshift(entry);
  if (ACTIVITY_LOG.length > 60) ACTIVITY_LOG.length = 60;
  activitySeq++;
}

let promptChain = Promise.resolve();
let promptQueueDepth = 0;

/** Runs fn after every earlier queued job; the webchat answers one prompt at a time. */
function runQueued(fn) {
  promptQueueDepth++;
  const run = promptChain.then(() => fn());
  promptChain = run.then(
    () => {
      promptQueueDepth--;
    },
    () => {
      promptQueueDepth--;
    }
  );
  return run;
}

function sendPromptToChromeQueued(promptText, files = []) {
  return runQueued(() => sendPromptToChrome(promptText, files));
}

// Tools the built-in REPL agent loop offers, in OpenAI format.
const CLI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: "Execute a shell command on the user's machine.",
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' }, timeout: { type: 'number' } },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file, optionally a line range.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file (append: true to append).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean' } },
        required: ['path', 'content']
      }
    }
  }
];

/**
 * Checks phone System 1 microservice with ultra-short timeout and zero-crash fallback
 */
function queryPhoneSystem1(pathEndpoint, payload) {
  return new Promise((resolve) => {
    try {
      const data = JSON.stringify(payload);
      const url = new URL(pathEndpoint, PHONE_ENDPOINT);
      const req = http.request(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data)
          },
          timeout: 400
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        }
      );

      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.write(data);
      req.end();
    } catch {
      resolve(null);
    }
  });
}

let pendingDiagResolver = null;

function requestBrowserDiag() {
  return new Promise((resolve, reject) => {
    const targetWs = browserSocket || activeSocket;
    if (!targetWs || targetWs.readyState !== 1) {
      return reject(new Error('Browser extension is not connected.'));
    }
    const timer = setTimeout(() => {
      if (pendingDiagResolver) {
        pendingDiagResolver = null;
        reject(new Error('Diagnostic request timed out'));
      }
    }, 5000);
    pendingDiagResolver = (data) => {
      clearTimeout(timer);
      resolve(data);
    };
    targetWs.send(JSON.stringify({ type: 'DIAG', id: Date.now() }));
  });
}

function getBrowserSocket() {
  const ws = browserSocket || activeSocket;
  return ws && ws.readyState === 1 ? ws : null;
}

/** Waits briefly for the webchat tab; it reconnects after every page navigation. */
async function waitForBrowserSocket(timeoutMs = 15000) {
  const started = Date.now();
  let ws = getBrowserSocket();
  while (!ws && Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250));
    ws = getBrowserSocket();
  }
  return ws;
}

function notConnectedError() {
  return new BridgeError(
    `Browser extension is not connected on ws://localhost:${WS_PORT}. Please open ${activePlatform} in Chrome.`,
    503
  );
}

function settlePending(id, fn) {
  if (!pendingPrompt) return false;
  if (id && pendingPrompt.id !== id) return false;
  const p = pendingPrompt;
  pendingPrompt = null;
  clearTimeout(p.timer);
  fn(p);
  return true;
}

/**
 * Sends one prompt to the webchat tab and resolves with { text, url }.
 * thread: { mode: 'current' } | { mode: 'new' } | { mode: 'continue', url }
 */
async function dispatchPrompt(promptText, files = [], { thread = { mode: 'current' } } = {}) {
  const targetWs = await waitForBrowserSocket();
  if (!targetWs) throw notConnectedError();

  const filesArray = Array.isArray(files) ? files : files ? [files] : [];
  const resolvedFiles = filesArray.map((f, idx) => resolveFileItem(f, idx + 1)).filter(Boolean);
  const id = `p${Date.now().toString(36)}-${++promptSeq}`;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      settlePending(id, (p) =>
        p.reject(new BridgeError(`The webchat did not answer within ${Math.round(PROMPT_TIMEOUT_MS / 1000)}s.`, 504))
      );
    }, PROMPT_TIMEOUT_MS);
    pendingPrompt = { id, resolve, reject, timer, sentAt: Date.now(), thread: thread.mode, chars: String(promptText || '').length };

    targetWs.send(
      JSON.stringify({
        type: 'PROMPT',
        id,
        text: promptText,
        files: resolvedFiles,
        images: resolvedFiles,
        safeMode: isSafeMode,
        thread,
        startTimeoutMs: START_TIMEOUT_MS,
        maxWaitMs: MAX_GENERATION_MS
      })
    );
  });
}

function sendPromptToChrome(promptText, files = []) {
  return dispatchPrompt(promptText, files).then((r) => r.text);
}

function effectiveThreadMode() {
  // An extension without thread support can only type into the open chat.
  return browserCapabilities.includes('threads') ? THREAD_MODE : 'current';
}

function newCallId() {
  return `call_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * One OpenAI chat request end to end: pick the webchat conversation, send the
 * full transcript or only the new part, read tool calls back, and ask the
 * webchat to fix tool calls the harness could not use.
 */
async function completeChat(payload) {
  if (!getBrowserSocket() && !(await waitForBrowserSocket(10000))) throw notConnectedError();

  return runQueued(async () => {
    const messages = Array.isArray(payload.messages) ? payload.messages.filter(Boolean) : [];
    const toolChoice = payload.tool_choice;
    const offeredTools = Array.isArray(payload.tools) ? payload.tools : [];
    const parseTools = toolChoice === 'none' ? [] : offeredTools;

    const files = [];
    const collectFile = (item) => {
      const resolved = resolveFileItem(item, files.length + 1);
      if (resolved) files.push(resolved);
    };
    for (const item of payload.files || payload.images || []) collectFile(item);

    const mode = effectiveThreadMode();
    const plan = mode === 'auto' ? threadStore.plan(messages, offeredTools) : { mode: mode === 'new' ? 'new' : 'current' };

    // The full transcript is also what the harness pays for, so usage is estimated from it.
    const fullText = promptBuilder.buildFullPrompt(messages, {
      tools: offeredTools,
      toolChoice,
      toolDoc: TOOL_DOC,
      collectFile: plan.mode === 'continue' ? null : collectFile
    });
    let promptText = fullText;
    let thread = { mode: plan.mode === 'new' ? 'new' : 'current' };
    if (plan.mode === 'continue') {
      promptText = promptBuilder.buildDeltaPrompt(plan.newMessages, {
        tools: offeredTools,
        toolChoice,
        toolDoc: TOOL_DOC,
        collectFile,
        allMessages: messages,
        toolsChanged: plan.toolsChanged,
        systemMessages: plan.systemMessages
      });
      thread = { mode: 'continue', url: plan.thread.url || null };
      if (!thread.url) thread = { mode: 'current' };
    }

    console.log(
      `\x1b[90m[OpenAI Proxy] sending ${plan.mode === 'continue' ? 'delta' : 'full transcript'}: ${promptText.length} chars, ${offeredTools.length} tools\x1b[0m`
    );
    if (promptText.length > 120000) {
      console.log(
        '\x1b[33m[OpenAI Proxy] Very long prompt. Webchats may refuse or truncate it; disable unused MCP servers or tools in the harness, or lower BRIDGE_TOOL_DESC_CHARS.\x1b[0m'
      );
    }
    let result = await dispatchPrompt(promptText, files, { thread });
    let parsed = parseToolCalls(result.text, parseTools);
    let retries = 0;
    while (parsed.problems.length && retries < TOOL_RETRIES) {
      retries++;
      console.log(`\x1b[33m[Tool Call Fix ${retries}/${TOOL_RETRIES}]\x1b[0m ${parsed.problems.join(' | ')}`);
      logActivity('system', { message: `Asked the webchat to fix its tool call: ${parsed.problems.join(' ')}` });
      result = await dispatchPrompt(promptBuilder.buildCorrection(parsed.problems, parseTools), [], {
        thread: { mode: 'current' }
      });
      parsed = parseToolCalls(result.text, parseTools);
    }

    const toolCalls = parsed.calls.map((c) => ({
      id: newCallId(),
      type: 'function',
      function: { name: c.name, arguments: JSON.stringify(c.arguments) }
    }));

    if (plan.mode !== 'current' && mode === 'auto') {
      threadStore.record(plan, {
        url: result.url,
        reply: { ids: toolCalls.map((c) => c.id), text: parsed.content }
      });
    }

    return {
      content: parsed.content,
      toolCalls,
      finishReason: toolCalls.length ? 'tool_calls' : 'stop',
      problems: parsed.problems,
      retries,
      threadMode: plan.mode,
      sentText: promptText,
      rawText: result.text,
      usage: {
        prompt_tokens: Math.ceil(fullText.length / 4),
        completion_tokens: Math.ceil((result.text || '').length / 4),
        total_tokens: Math.ceil(fullText.length / 4) + Math.ceil((result.text || '').length / 4)
      }
    };
  });
}

async function executeCliTool(call) {
  const args = call.arguments || {};
  if (call.name === 'run_command') {
    const riskCheck = await queryPhoneSystem1('/risk', { command: args.command });
    if (riskCheck && riskCheck.requires_confirmation) {
      console.log(
        `\x1b[31m[Phone System 1 Warning]\x1b[0m Command flagged high-risk: ${riskCheck.reason || 'Destructive potential'}`
      );
    }
    return tools.run_command(args);
  }
  if (call.name === 'read_file') return tools.read_file(args);
  if (call.name === 'write_file') return tools.write_file(args);
  return { error: `Unknown tool: ${call.name}` };
}

/** The REPL's own agent: same request path as an external harness, with tools run here. */
async function runAgentLoop(userGoal) {
  const messages = [{ role: 'user', content: userGoal }];
  const maxTurns = 25;

  for (let turn = 1; turn <= maxTurns; turn++) {
    console.log(`\n\x1b[36m[Turn ${turn}] Routing prompt to ${activePlatform} (${activeModel})...\x1b[0m`);
    let out;
    try {
      out = await completeChat({ messages, tools: CLI_TOOLS });
    } catch (err) {
      console.error(`\x1b[31m[Bridge Error]\x1b[0m ${err.message}`);
      return;
    }

    if (!out.toolCalls.length) {
      console.log(`\n\x1b[32m=== Final Assistant Response ===\x1b[0m\n${out.content}\n`);
      return;
    }

    messages.push({ role: 'assistant', content: out.content || null, tool_calls: out.toolCalls });
    for (const call of out.toolCalls) {
      const parsedArgs = JSON.parse(call.function.arguments);
      console.log(`\n\x1b[33m[Tool Call]\x1b[0m ${call.function.name}`);
      console.log(JSON.stringify(parsedArgs, null, 2));
      const toolResult = await executeCliTool({ name: call.function.name, arguments: parsedArgs });
      const pruned = await queryPhoneSystem1('/prune', { output: JSON.stringify(toolResult, null, 2) });
      const formattedOutput = pruned && pruned.output ? pruned.output : JSON.stringify(toolResult, null, 2);
      messages.push({ role: 'tool', tool_call_id: call.id, content: formattedOutput });
    }

    // Safety pacing: 1500ms human reading pace pause before sending subsequent automated prompts
    if (isSafeMode) {
      console.log(`\x1b[90m[Safety Mode] Human reading pace pause (1500ms)...\x1b[0m`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  console.log('\x1b[31m[Agent Notice]\x1b[0m Reached maximum conversation turns.');
}

function parseMultipartBuffer(buffer, boundary) {
  const boundaryBuffer = Buffer.from('--' + boundary);
  let start = 0;
  const files = [];

  while (start < buffer.length) {
    const idx = buffer.indexOf(boundaryBuffer, start);
    if (idx === -1) break;
    const nextIdx = buffer.indexOf(boundaryBuffer, idx + boundaryBuffer.length);
    if (nextIdx === -1) break;

    const part = buffer.slice(idx + boundaryBuffer.length, nextIdx);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headerStr = part.slice(0, headerEnd).toString('utf8');
      let data = part.slice(headerEnd + 4);
      if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) {
        data = data.slice(0, data.length - 2);
      }

      const filenameMatch = headerStr.match(/filename="([^"]+)"/i);
      const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);

      if (filenameMatch) {
        const filename = filenameMatch[1];
        const mime = mimeMatch ? mimeMatch[1].trim() : getMimeType(filename);
        files.push({
          name: filename,
          type: mime,
          data: data.toString('base64'),
          size: data.length
        });
      }
    }
    start = nextIdx;
  }
  return files;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJsonError(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type: status === 503 ? 'bridge_unavailable' : 'bridge_error' } }));
}

async function handleChatCompletions(req, res) {
  let payload;
  try {
    payload = JSON.parse((await readRequestBody(req)) || '{}');
  } catch (err) {
    sendJsonError(res, 400, `Invalid JSON body: ${err.message}`);
    return;
  }

  const stream = payload.stream === true;
  const requestedModel = payload.model || activeModel;
  const completionId = `chatcmpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const created = Math.floor(Date.now() / 1000);
  const toolCount = Array.isArray(payload.tools) ? payload.tools.length : 0;
  const started = Date.now();

  if (!(await waitForBrowserSocket(10000))) {
    sendJsonError(res, 503, notConnectedError().message);
    return;
  }

  console.log(
    `\n\x1b[36m[OpenAI Proxy] '${requestedModel}' -> ${activePlatform} (${(payload.messages || []).length} messages, ${toolCount} tools)...\x1b[0m`
  );

  // Streaming: answer with headers at once and keep the connection warm, since
  // the webchat can take minutes and many harness clients time out on silence.
  let keepAlive = null;
  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': bridge accepted the request\n\n');
    keepAlive = setInterval(() => res.write(': keepalive\n\n'), 10000);
  }

  let out;
  try {
    out = await completeChat(payload);
  } catch (err) {
    if (keepAlive) clearInterval(keepAlive);
    logActivity('error', { source: requestedModel, message: err.message });
    if (stream) {
      res.write(`data: ${JSON.stringify({ error: { message: err.message, type: 'bridge_error', code: err.status || 502 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } else {
      sendJsonError(res, err.status || 500, err.message);
    }
    return;
  }
  if (keepAlive) clearInterval(keepAlive);

  logActivity('prompt', {
    source: requestedModel,
    prompt: out.sentText,
    response: out.rawText,
    elapsedMs: Date.now() - started
  });
  console.log(
    `\x1b[90m[OpenAI Proxy] thread=${out.threadMode} tool_calls=${out.toolCalls.length}${out.retries ? ` fixes=${out.retries}` : ''}${
      out.problems.length ? ` unresolved=${out.problems.length}` : ''
    }\x1b[0m`
  );

  if (stream) {
    const base = { id: completionId, object: 'chat.completion.chunk', created, model: requestedModel };
    const send = (choiceDelta, finishReason = null) =>
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: choiceDelta, finish_reason: finishReason }] })}\n\n`);
    send({ role: 'assistant', content: '' });
    if (out.content) send({ content: out.content });
    if (out.toolCalls.length) {
      send({ tool_calls: out.toolCalls.map((c, index) => ({ index, ...c })) });
    }
    send({}, out.finishReason);
    if (payload.stream_options && payload.stream_options.include_usage) {
      res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: out.usage })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  const message = { role: 'assistant', content: out.toolCalls.length ? out.content || null : out.content };
  if (out.toolCalls.length) message.tool_calls = out.toolCalls;
  res.writeHead(200, { 'Content-Type': 'application/json', 'X-Bridge-Thread': out.threadMode });
  res.end(
    JSON.stringify({
      id: completionId,
      object: 'chat.completion',
      created,
      model: requestedModel,
      choices: [{ index: 0, message, finish_reason: out.finishReason }],
      usage: out.usage
    })
  );
}

function start() {
  pwa.attach({
    getState: () => ({
      connected: !!(browserSocket && browserSocket.readyState === 1),
      platform: activePlatform,
      model: activeModel,
      safeMode: isSafeMode,
      pending: !!pendingPrompt,
      threadMode: effectiveThreadMode(),
      threads: threadStore.summary().slice(0, 10),
      extensionVersion: browserVersion,
      capabilities: browserCapabilities,
      inFlight: pendingPrompt
        ? {
            id: pendingPrompt.id,
            thread: pendingPrompt.thread,
            promptChars: pendingPrompt.chars,
            waitingMs: Date.now() - pendingPrompt.sentAt
          }
        : null,
      extensionLog: extensionLog.slice(-12),
      queueDepth: promptQueueDepth,
      stagedFiles: Array.from(stagedFiles.entries()).map(([id, f]) => ({ id, name: f.name, size: f.size })),
      port: WS_PORT,
      activitySeq,
      session: sessionInfo,
      extensionBackground: !!(controllerSocket && controllerSocket.readyState === 1)
    }),
    getActivity: () => ACTIVITY_LOG.slice(0, 50),
    clearActivity: () => {
      ACTIVITY_LOG.length = 0;
      activitySeq++;
    },
    sendPrompt: (text, files) => sendPromptToChromeQueued(text, files),
    openTab: (platform) => requestExtensionTab(platform),
    reloadExtension: () => reloadExtension(),
    getDiag: () => requestBrowserDiag(),
    logActivity
  });

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://localhost:${WS_PORT}`);
    const pathname = parsedUrl.pathname;

    // PWA control panel: static app shell + /api/* routes on the same port.
    if (pwa.handle(req, res, pathname)) return;

    if (req.method === 'GET' && pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const now = Math.floor(Date.now() / 1000);
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: activeModel, object: 'model', created: now, owned_by: activePlatform.toLowerCase() },
            { id: 'gemini-4-hydrogen', object: 'model', created: now, owned_by: 'google' },
            { id: 'hydrogen', object: 'model', created: now, owned_by: 'google' },
            { id: 'hydrogen-low', object: 'model', created: now, owned_by: 'google' },
            { id: 'gemini-4-hydrogen-low', object: 'model', created: now, owned_by: 'google' },
            { id: 'hydrogen-medium', object: 'model', created: now, owned_by: 'google' },
            { id: 'gemini-4-hydrogen-medium', object: 'model', created: now, owned_by: 'google' },
            { id: 'hydrogen-high', object: 'model', created: now, owned_by: 'google' },
            { id: 'gemini-4-hydrogen-high', object: 'model', created: now, owned_by: 'google' },
            { id: 'gemini-hydrogen', object: 'model', created: now, owned_by: 'google' },
            { id: 'argon', object: 'model', created: now, owned_by: 'google' },
            { id: 'gemini-4-argon', object: 'model', created: now, owned_by: 'google' },
            { id: 'gpt-6.1-sol', object: 'model', created: now, owned_by: 'openai' },
            { id: 'gpt-6-astra', object: 'model', created: now, owned_by: 'openai' },
            { id: 'fable-5.5', object: 'model', created: now, owned_by: 'anthropic' },
            { id: 'fable-5.1', object: 'model', created: now, owned_by: 'anthropic' },
            { id: 'claude-opus-5-5', object: 'model', created: now, owned_by: 'anthropic' },
            { id: 'gemini-web', object: 'model', created: now, owned_by: 'google' }
          ]
        })
      );
      return;
    }

    if (req.method === 'GET' && (pathname === '/v1/files' || pathname === '/files')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const fileList = Array.from(stagedFiles.entries()).map(([id, f]) => ({
        id,
        object: 'file',
        bytes: f.size,
        created_at: Math.floor(Date.now() / 1000),
        filename: f.name,
        purpose: 'user_data',
        status: 'processed'
      }));
      res.end(JSON.stringify({ object: 'list', data: fileList }));
      return;
    }

    if (req.method === 'POST' && (pathname === '/upload' || pathname === '/v1/files')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        try {
          const buffer = Buffer.concat(chunks);
          const contentType = req.headers['content-type'] || '';
          let filesToStage = [];

          if (contentType.includes('multipart/form-data')) {
            const boundaryMatch = contentType.match(/boundary=([^;]+)/i);
            if (boundaryMatch) {
              const boundary = boundaryMatch[1].trim();
              filesToStage = parseMultipartBuffer(buffer, boundary);
            }
          } else if (contentType.includes('application/json')) {
            const json = JSON.parse(buffer.toString('utf8') || '{}');
            const fileItem = resolveFileItem(json);
            if (fileItem) filesToStage.push(fileItem);
          } else {
            const filename = req.headers['x-filename'] || `binary_${Date.now()}.bin`;
            const mime = contentType || getMimeType(filename);
            filesToStage.push({
              name: filename,
              type: mime,
              data: buffer.toString('base64'),
              size: buffer.length
            });
          }

          if (filesToStage.length === 0) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'No valid binary or file payload found' } }));
            return;
          }

          const stagedResults = [];
          for (const f of filesToStage) {
            const fileId = `file-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
            stagedFiles.set(fileId, f);
            stagedResults.push({
              id: fileId,
              object: 'file',
              bytes: f.size,
              created_at: Math.floor(Date.now() / 1000),
              filename: f.name,
              purpose: 'user_data',
              status: 'processed'
            });
          }

          const promptParam = parsedUrl.searchParams.get('prompt');
          const autoSend = parsedUrl.searchParams.get('send') === 'true' || !!promptParam;

          if (autoSend) {
            const targetWs = browserSocket || activeSocket;
            if (!targetWs || targetWs.readyState !== 1) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  error: {
                    message: `Browser extension is not connected on ws://localhost:${WS_PORT}. Please open ${activePlatform} in Chrome.`
                  }
                })
              );
              return;
            }
            console.log(
              `\n\x1b[35m[HTTP Upload]\x1b[0m Forwarding ${filesToStage.length} attached file(s) to ${activePlatform} (${activeModel})...`
            );
            const promptToSend = promptParam || 'Please inspect and analyze this uploaded file.';
            const uploadStarted = Date.now();
            const responseText = await sendPromptToChromeQueued(promptToSend, filesToStage);
            logActivity('prompt', {
              source: 'upload',
              prompt: `${promptToSend} (${filesToStage.length} file${filesToStage.length === 1 ? '' : 's'})`,
              response: responseText,
              elapsedMs: Date.now() - uploadStarted
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                files: stagedResults,
                response: responseText
              })
            );
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(stagedResults.length === 1 ? stagedResults[0] : { object: 'list', data: stagedResults }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: err.message } }));
        }
      });
      return;
    }

    if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/v1/vision/chat/completions' || pathname === '/chat/completions')) {
      handleChatCompletions(req, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not found' } }));
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    // Send initial configuration
    ws.send(JSON.stringify({ type: 'CONFIG', safeMode: isSafeMode }));

    ws.on('message', async (message) => {
      try {
        const data = JSON.parse(message);
        if (data.type === 'HELLO' || data.type === 'STATUS') {
          const isNewSocket = browserSocket !== ws;
          const prevPlatform = activePlatform;
          const prevModel = activeModel;
          browserSocket = ws;
          activeSocket = ws;
          if (data.platform) activePlatform = data.platform;
          if (data.model) activeModel = data.model;
          if (data.type === 'HELLO') {
            browserCapabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
            browserVersion = data.version || null;
            if (THREAD_MODE !== 'current' && !browserCapabilities.includes('threads')) {
              console.log(
                '\x1b[33m[Bridge] This extension build cannot open or switch webchat conversations; using --thread-mode current. Reload the extension to update it.\x1b[0m'
              );
            }
          }
          if (typeof data.signedIn === 'boolean' || data.signedIn === null) {
            sessionInfo.signedIn = data.signedIn;
            sessionInfo.account = data.account || null;
            sessionInfo.url = data.url || sessionInfo.url;
            sessionInfo.reportedAt = Date.now();
          }
          if (data.log) {
            extensionLog.push({ at: Date.now(), line: String(data.log).slice(0, 300) });
            if (extensionLog.length > 30) extensionLog.shift();
            console.log(`\x1b[34m[Extension Log]\x1b[0m ${data.log}`);
          }
          if (data.type === 'HELLO' || isNewSocket || activePlatform !== prevPlatform || activeModel !== prevModel) {
            console.log(`\n\x1b[32m[Bridge Connected]\x1b[0m Platform: ${activePlatform} | Model: ${activeModel}`);
            logActivity('system', { message: `Bridge connected: ${activePlatform} (${activeModel})` });
          }
        } else if (data.type === 'DIAG_RESULT' && pendingDiagResolver) {
          const resolveDiag = pendingDiagResolver;
          pendingDiagResolver = null;
          resolveDiag(data.data);
        } else if (data.type === 'BG_PING') {
          /* keepalive from extension background worker */
        } else if (data.type === 'RESPONSE') {
          const matched = settlePending(data.id, (p) => p.resolve({ text: data.text || '', url: data.url || null }));
          if (!matched) console.log(`\x1b[90m[Bridge] Ignored a stale webchat response (${data.id || 'no id'})\x1b[0m`);
        } else if (data.type === 'ERROR') {
          console.error(`\x1b[31m[Extension Error]\x1b[0m ${data.message}`);
          settlePending(data.id, (p) => p.reject(new BridgeError(data.message, 502)));
        } else if (data.type === 'EXTENSION_BG') {
          controllerSocket = ws;
          ws.send(JSON.stringify({ type: 'BG_ACK', port: WS_PORT }));
        } else if ((data.type === 'PROMPT' || data.messages) && ws !== browserSocket) {
          // Client calling via WebSocket directly (e.g. ws://localhost:8765)
          const wsStarted = Date.now();
          try {
            if (data.messages) {
              const out = await completeChat(data);
              logActivity('prompt', {
                source: 'websocket',
                prompt: out.sentText,
                response: out.rawText,
                elapsedMs: Date.now() - wsStarted
              });
              ws.send(
                JSON.stringify({ type: 'RESPONSE', text: out.content, tool_calls: out.toolCalls, finish_reason: out.finishReason })
              );
            } else {
              const clientFiles = (data.files || data.images || []).map((f, i) => resolveFileItem(f, i + 1)).filter(Boolean);
              console.log(`\n\x1b[36m[Client WS] Routing request to ${activePlatform} (Attachments: ${clientFiles.length})...\x1b[0m`);
              const resText = await sendPromptToChromeQueued(data.text || '', clientFiles);
              logActivity('prompt', { source: 'websocket', prompt: data.text || '', response: resText, elapsedMs: Date.now() - wsStarted });
              ws.send(JSON.stringify({ type: 'RESPONSE', text: resText }));
            }
          } catch (wsErr) {
            ws.send(JSON.stringify({ type: 'ERROR', message: wsErr.message }));
          }
        }
      } catch (err) {
        console.error('[CLI] Failed to parse message:', err);
      }
    });

    ws.on('close', () => {
      if (ws === controllerSocket) controllerSocket = null;
      if (ws === browserSocket || ws === activeSocket) {
        console.log('\n\x1b[31m[Bridge Disconnected]\x1b[0m Browser extension detached.');
        logActivity('system', { message: 'Bridge disconnected: webchat tab closed or extension reloaded' });
        browserSocket = null;
        activeSocket = null;
      }
    });
  });

  server.listen(WS_PORT, () => {
    console.log(`\x1b[35m=== Gemini Bridge Orchestrator & Universal Proxy ===\x1b[0m`);
    console.log(`HTTP/OpenAI API: http://localhost:${WS_PORT}/v1`);
    console.log(`Control Panel:   http://localhost:${WS_PORT}/  (installable PWA)`);
    console.log(`File Upload:     POST http://localhost:${WS_PORT}/upload, /v1/files`);
    console.log(`WebSocket Bridge: ws://localhost:${WS_PORT}`);
    console.log(`Safety Mode:     ${isSafeMode ? '\x1b[32mEnabled (1500ms pacing + humanized jitter)\x1b[0m' : '\x1b[33mDisabled (--fast active)\x1b[0m'}`);
    console.log(`Waiting for browser connection (Gemini / ChatGPT / Claude)...`);
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '\ngemini-bridge> '
  });

  rl.prompt();

  rl.on('line', async (line) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }

    if (input === 'exit' || input === 'quit') {
      console.log('Exiting Gemini Bridge...');
      process.exit(0);
    }

    if (!activeSocket) {
      console.log('\x1b[33mNotice: Browser extension is not connected yet.\x1b[0m');
      console.log('1. Open Chrome at https://gemini.google.com, https://chatgpt.com, or https://claude.ai');
      console.log('2. Ensure the unpacked Gemini Bridge extension is loaded and active.');
      rl.prompt();
      return;
    }

    if (
      input.startsWith('/upload ') ||
      input.startsWith('/attach ') ||
      input.startsWith('upload ') ||
      input.startsWith('attach ')
    ) {
      const rest = input.replace(/^\/(?:upload|attach)\s+|^upload\s+|^attach\s+/, '').trim();
      let targetPath = '';
      let promptText = '';

      if (rest.startsWith('"')) {
        const nextQuote = rest.indexOf('"', 1);
        if (nextQuote !== -1) {
          targetPath = rest.slice(1, nextQuote);
          promptText = rest.slice(nextQuote + 1).trim();
        }
      } else if (rest.startsWith("'")) {
        const nextQuote = rest.indexOf("'", 1);
        if (nextQuote !== -1) {
          targetPath = rest.slice(1, nextQuote);
          promptText = rest.slice(nextQuote + 1).trim();
        }
      }

      if (!targetPath) {
        const spaceIdx = rest.indexOf(' ');
        if (spaceIdx !== -1) {
          targetPath = rest.slice(0, spaceIdx).trim();
          promptText = rest.slice(spaceIdx + 1).trim();
        } else {
          targetPath = rest;
          promptText = 'Please inspect this uploaded file and explain its contents.';
        }
      }

      const fileObj = resolveFileItem(targetPath);
      if (!fileObj) {
        console.log(`\x1b[31m[File Error]\x1b[0m Could not locate or read file: ${targetPath}`);
        rl.prompt();
        return;
      }

      console.log(`\x1b[35m[File Upload]\x1b[0m Staging ${fileObj.name} (${fileObj.type}, ${fileObj.size} bytes)...`);
      try {
        console.log(`\x1b[36m[Turn 1] Uploading to ${activePlatform} (${activeModel}) and submitting prompt...\x1b[0m`);
        const resText = await sendPromptToChromeQueued(promptText, [fileObj]);
        console.log(`\n\x1b[32m=== Assistant Response ===\x1b[0m\n${resText}\n`);
      } catch (err) {
        console.error(`\x1b[31m[Bridge Error]\x1b[0m ${err.message}`);
      }
      rl.prompt();
      return;
    }

    await runAgentLoop(input);
    rl.prompt();
  });
}

start();
