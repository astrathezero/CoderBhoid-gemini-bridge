'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const anthropic = require('../lib/anthropic');
const { policyBlockMode, policyBlockNotice } = require('../lib/redact');

const ROOT = path.join(__dirname, '..');

/* ---------------- unit: policyBlockNotice / policyBlockMode ---------------- */

test('policyBlockNotice without reasons is the plain content_policy notice', () => {
  const notice = policyBlockNotice(new Error('blocked'));
  assert.ok(
    notice.startsWith('[gemini-bridge] BLOCKED BY GEMINI ENTERPRISE POLICY (content_policy). '),
    notice
  );
  assert.ok(!notice.includes('content_policy:'), notice);
  assert.match(notice, /This message comes from the bridge, not the model/);
  assert.match(notice, /contains personal data \(national\/tax ID or bank numbers, names with salaries\) or credentials/);
  assert.match(notice, /Do not repeat the same request or re-read the same content/);
  assert.ok(!notice.includes('\n'), 'notice is one paragraph');
});

test('policyBlockNotice includes answerSkippedReasons when present', () => {
  const err = new Error('blocked');
  err.answerSkippedReasons = ['CUSTOMER_POLICY_VIOLATION'];
  const notice = policyBlockNotice(err);
  assert.ok(
    notice.startsWith('[gemini-bridge] BLOCKED BY GEMINI ENTERPRISE POLICY (content_policy: CUSTOMER_POLICY_VIOLATION). '),
    notice
  );

  const multi = policyBlockNotice({ answerSkippedReasons: ['CUSTOMER_POLICY_VIOLATION', 'OTHER_REASON'] });
  assert.ok(multi.includes('(content_policy: CUSTOMER_POLICY_VIOLATION, OTHER_REASON)'), multi);

  const fallback = policyBlockNotice({ reasons: ['CUSTOMER_POLICY_VIOLATION'] });
  assert.ok(fallback.includes('(content_policy: CUSTOMER_POLICY_VIOLATION)'), fallback);

  assert.ok(policyBlockNotice(null).includes('(content_policy).'));
  assert.ok(policyBlockNotice(undefined).includes('(content_policy).'));
  assert.ok(policyBlockNotice({ answerSkippedReasons: [] }).includes('(content_policy).'));
});

test('policyBlockMode is reply unless BRIDGE_POLICY_BLOCK is exactly error (trimmed, case-insensitive)', () => {
  assert.equal(policyBlockMode({}), 'reply');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: undefined }), 'reply');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: '' }), 'reply');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: 'reply' }), 'reply');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: 'nonsense' }), 'reply');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: 'error' }), 'error');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: ' ERROR ' }), 'error');
  assert.equal(policyBlockMode({ BRIDGE_POLICY_BLOCK: 'Error' }), 'error');

  const prev = process.env.BRIDGE_POLICY_BLOCK;
  try {
    delete process.env.BRIDGE_POLICY_BLOCK;
    assert.equal(policyBlockMode(), 'reply');
    process.env.BRIDGE_POLICY_BLOCK = 'error';
    assert.equal(policyBlockMode(), 'error');
  } finally {
    if (prev === undefined) delete process.env.BRIDGE_POLICY_BLOCK;
    else process.env.BRIDGE_POLICY_BLOCK = prev;
  }
});

test('anthropic mapping: content_filter becomes stop_reason refusal (response and stream delta)', () => {
  const res = anthropic.toAnthropicResponse(
    { content: 'notice text', toolCalls: [], finishReason: 'content_filter', usage: { prompt_tokens: 3, completion_tokens: 2 } },
    { model: 'gemini-enterprise', id: 'msg_policy1' }
  );
  assert.equal(res.stop_reason, 'refusal');
  assert.equal(res.stop_sequence, null);
  assert.deepEqual(res.content, [{ type: 'text', text: 'notice text' }]);

  const events = anthropic.buildStreamEvents(res);
  const delta = events.find((e) => e.type === 'message_delta');
  assert.ok(delta, 'stream events include message_delta');
  assert.equal(delta.delta.stop_reason, 'refusal');

  // OpenAI-shaped completion with finish_reason content_filter maps the same way.
  const fromOpenAI = anthropic.toAnthropicResponse(
    {
      id: 'chatcmpl-1',
      choices: [{ message: { role: 'assistant', content: 'notice' }, finish_reason: 'content_filter' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 }
    },
    { model: 'gemini-enterprise', id: 'msg_policy2' }
  );
  assert.equal(fromOpenAI.stop_reason, 'refusal');
});

/* ---------------- integration helpers (as in test/redact.test.js) ---------------- */

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

async function startBridge(extraEnv = {}) {
  const env = { ...process.env, BRIDGE_THREADS_FILE: 'off', BRIDGE_USAGE_LOG: 'off', BRIDGE_BLOCKED_DIR: 'off', BRIDGE_TAB_WAIT_MS: '800', ...extraEnv };
  delete env.BRIDGE_DEFAULT_PLATFORM;
  delete env.BRIDGE_REDACT_SECRETS;
  delete env.BRIDGE_POLICY_BLOCK;
  if (extraEnv.BRIDGE_REDACT_SECRETS) env.BRIDGE_REDACT_SECRETS = extraEnv.BRIDGE_REDACT_SECRETS;
  if (extraEnv.BRIDGE_POLICY_BLOCK) env.BRIDGE_POLICY_BLOCK = extraEnv.BRIDGE_POLICY_BLOCK;
  let lastOutput = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await freePort();
    const child = spawn(process.execPath, ['cli.js', '-p', String(port)], {
      cwd: ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (d) => {
      output += d;
    });
    child.stderr.on('data', (d) => {
      output += d;
    });
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10000;
    for (;;) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`${base}/api/status`);
        if (res.ok && child.exitCode === null) return { child, port, base, output: () => output };
      } catch {}
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    lastOutput = output;
    if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.race([new Promise((r) => child.once('exit', r)), new Promise((r) => setTimeout(r, 1000))]);
  }
  throw new Error(`bridge did not start.\n${lastOutput}`);
}

async function stopBridge(bridge) {
  const { child } = bridge;
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    new Promise((r) => setTimeout(r, 3000)).then(() => child.kill('SIGKILL'))
  ]);
}

async function getStatus(base) {
  const res = await fetch(`${base}/api/status`);
  assert.equal(res.ok, true);
  return res.json();
}

async function waitFor(base, predicate, label) {
  const deadline = Date.now() + 8000;
  for (;;) {
    let ok = false;
    try {
      ok = await predicate();
    } catch {}
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function connectTab(port, { platform, model, url }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const prompts = [];
    let replyText = `reply from ${platform}`;
    let errorReply = null;
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.type !== 'PROMPT') return;
      prompts.push(msg);
      if (errorReply) {
        ws.send(JSON.stringify({ type: 'ERROR', id: msg.id, url, ...errorReply }));
      } else {
        ws.send(JSON.stringify({ type: 'RESPONSE', id: msg.id, text: replyText, url }));
      }
    });
    ws.on('error', () => {});
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'HELLO',
          platform,
          model,
          url,
          ready: true,
          focused: true,
          capabilities: ['threads', 'prompt-ids'],
          version: 'test',
          signedIn: true,
          account: 'te***@example.com'
        })
      );
      setTimeout(
        () => resolve({ ws, prompts, setReply: (text) => (replyText = text), setErrorReply: (err) => (errorReply = err) }),
        100
      );
    });
    ws.on('error', reject);
  });
}

async function postJson(base, pathname, body, headers = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const ANTHROPIC_HEADERS = { 'x-api-key': 'anything', 'anthropic-version': '2023-06-01' };

function assertOpenAINotice(r, { reason } = {}) {
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get('x-bridge-policy-block'), 'content_policy');
  assert.ok(r.json && r.json.choices && r.json.choices[0], r.text);
  assert.equal(r.json.choices[0].finish_reason, 'content_filter');
  const message = r.json.choices[0].message;
  assert.equal(message.role, 'assistant');
  assert.ok(message.content.includes('BLOCKED BY GEMINI ENTERPRISE POLICY'), message.content);
  if (reason) assert.ok(message.content.includes(reason), message.content);
  assert.equal(message.tool_calls, undefined);
  assert.ok(r.json.usage && typeof r.json.usage === 'object', r.text);
  assert.ok(!r.json.error, r.text);
}

function assertAnthropicNotice(r, { reason } = {}) {
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get('x-bridge-policy-block'), 'content_policy');
  assert.ok(r.json, r.text);
  assert.equal(r.json.type, 'message');
  assert.equal(r.json.stop_reason, 'refusal');
  assert.equal(r.json.content.length, 1);
  assert.equal(r.json.content[0].type, 'text');
  assert.ok(r.json.content[0].text.includes('BLOCKED BY GEMINI ENTERPRISE POLICY'), r.json.content[0].text);
  if (reason) assert.ok(r.json.content[0].text.includes(reason), r.json.content[0].text);
}

async function openAIStream(base) {
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gemini-enterprise', stream: true, messages: [{ role: 'user', content: 'anything' }] })
  });
  const text = await res.text();
  const chunks = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice('data:'.length).trim();
    if (payload === '[DONE]') continue;
    chunks.push(JSON.parse(payload));
  }
  return { status: res.status, text, chunks };
}

function assertOpenAIStreamNotice({ status, text, chunks }, { reason } = {}) {
  assert.equal(status, 200, text);
  assert.ok(text.trimEnd().endsWith('[DONE]'), text);
  assert.doesNotMatch(text, /"error"\s*:/);
  const finish = chunks.find((c) => c.choices && c.choices[0] && c.choices[0].finish_reason === 'content_filter');
  assert.ok(finish, text);
  const content = chunks
    .map((c) => (c.choices && c.choices[0] && c.choices[0].delta ? c.choices[0].delta.content || '' : ''))
    .join('');
  assert.ok(content.includes('BLOCKED BY GEMINI ENTERPRISE POLICY'), content);
  if (reason) assert.ok(content.includes(reason), content);
}

async function anthropicStream(base) {
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ANTHROPIC_HEADERS },
    body: JSON.stringify({
      model: 'gemini-enterprise',
      max_tokens: 512,
      stream: true,
      messages: [{ role: 'user', content: 'anything' }]
    })
  });
  const text = await res.text();
  const events = [];
  let currentEvent = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('event:')) currentEvent = line.slice('event:'.length).trim();
    else if (line.startsWith('data:') && currentEvent) {
      events.push({ event: currentEvent, data: JSON.parse(line.slice('data:'.length).trim()) });
      currentEvent = null;
    }
  }
  return { status: res.status, text, events };
}

function assertAnthropicStreamNotice({ status, text, events }, { reason } = {}) {
  assert.equal(status, 200, text);
  assert.doesNotMatch(text, /event: error/);
  const delta = events.find((e) => e.data.type === 'message_delta');
  assert.ok(delta, text);
  assert.equal(delta.data.delta.stop_reason, 'refusal');
  const content = events
    .filter((e) => e.data.type === 'content_block_delta' && e.data.delta.type === 'text_delta')
    .map((e) => e.data.delta.text)
    .join('');
  assert.ok(content.includes('BLOCKED BY GEMINI ENTERPRISE POLICY'), content);
  if (reason) assert.ok(content.includes(reason), content);
}

const POLICY_REFUSAL_REPLY = 'Gemini Enterprise cannot reply as the input prompt is a security policy violation.';
const THAI_POLICY_REFUSAL_REPLY = 'ละเมิดนโยบายความปลอดภัย';

test('default reply mode: refusal text and extension ERROR become content_filter/refusal replies on both APIs', { timeout: 90000 }, async (t) => {
  // No BRIDGE_POLICY_BLOCK in env: reply is the default.
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;
  const tab = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/abc-123/r/session/s9'
  });
  t.after(() => tab.ws.close());
  await waitFor(base, async () => (await getStatus(base)).tabs.length === 1, 'enterprise tab connected');

  // --- refusal-text path (English) ---
  tab.setReply(POLICY_REFUSAL_REPLY);

  let r = await postJson(base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'anything at all' }]
  });
  assertOpenAINotice(r);

  await waitFor(
    base,
    async () => bridge.output().includes('[Bridge] Gemini Enterprise blocked the prompt; told the agent (content_filter)'),
    'policy block told-agent log line'
  );
  await waitFor(
    base,
    async () => {
      const res = await fetch(`${base}/api/activity`);
      const data = await res.json();
      return (
        Array.isArray(data.entries) &&
        data.entries.some((e) => e.type === 'error' && /security policy/.test(e.message || ''))
      );
    },
    'policy block error activity logged'
  );

  assertOpenAIStreamNotice(await openAIStream(base));

  r = await postJson(
    base,
    '/v1/messages',
    { model: 'gemini-enterprise', max_tokens: 512, messages: [{ role: 'user', content: 'anything at all' }] },
    ANTHROPIC_HEADERS
  );
  assertAnthropicNotice(r);

  assertAnthropicStreamNotice(await anthropicStream(base));

  // --- refusal-text path (Thai) ---
  tab.setReply(THAI_POLICY_REFUSAL_REPLY);
  r = await postJson(base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'anything at all' }]
  });
  assertOpenAINotice(r);

  // --- extension ERROR frame path (errorType content_policy) ---
  tab.setErrorReply({
    message:
      "Gemini Enterprise blocked the prompt (CUSTOMER_POLICY_VIOLATION): the organization's security policy rejected it, likely because tool output contained credentials or personal data.",
    errorType: 'content_policy',
    code: 'content_policy',
    answerSkippedReasons: ['CUSTOMER_POLICY_VIOLATION'],
    reasons: ['CUSTOMER_POLICY_VIOLATION']
  });

  r = await postJson(base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'anything at all' }]
  });
  assertOpenAINotice(r, { reason: 'CUSTOMER_POLICY_VIOLATION' });

  assertOpenAIStreamNotice(await openAIStream(base), { reason: 'CUSTOMER_POLICY_VIOLATION' });

  r = await postJson(
    base,
    '/v1/messages',
    { model: 'gemini-enterprise', max_tokens: 512, messages: [{ role: 'user', content: 'anything at all' }] },
    ANTHROPIC_HEADERS
  );
  assertAnthropicNotice(r, { reason: 'CUSTOMER_POLICY_VIOLATION' });

  assertAnthropicStreamNotice(await anthropicStream(base), { reason: 'CUSTOMER_POLICY_VIOLATION' });
});

test('a policy block saves the prompt as sent (masked) to BRIDGE_BLOCKED_DIR', { timeout: 60000 }, async (t) => {
  const fs = require('fs');
  const os = require('os');
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-blocked-it-')), 'blocked');
  const bridge = await startBridge({ BRIDGE_BLOCKED_DIR: dir });
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;
  const tab = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/abc-123/r/session/s10'
  });
  t.after(() => tab.ws.close());
  await waitFor(base, async () => (await getStatus(base)).tabs.length === 1, 'enterprise tab connected');

  // A normal reply saves nothing.
  let r = await postJson(base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'hello' }]
  });
  assert.equal(r.status, 200);
  assert.equal(fs.existsSync(dir), false);

  tab.setErrorReply({
    message: 'Gemini Enterprise blocked the prompt (CUSTOMER_POLICY_VIOLATION).',
    errorType: 'content_policy',
    code: 'content_policy',
    answerSkippedReasons: ['CUSTOMER_POLICY_VIOLATION'],
    reasons: ['CUSTOMER_POLICY_VIOLATION']
  });
  r = await postJson(base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'customer tax id 1100500123456, card 4111111111111111' }]
  });
  assertOpenAINotice(r, { reason: 'CUSTOMER_POLICY_VIOLATION' });

  await waitFor(base, async () => fs.existsSync(dir) && fs.readdirSync(dir).length === 1, 'blocked prompt file');
  const body = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  assert.match(body, /^platform: Gemini Enterprise$/m);
  assert.match(body, /^reasons: {2}CUSTOMER_POLICY_VIOLATION$/m);
  assert.match(body, /customer tax id PII_ID_[0-9a-f]{8}, card PII_CARD_[0-9a-f]{8}/);
  assert.ok(!body.includes('1100500123456') && !body.includes('4111111111111111'), 'the saved prompt is the masked one');
  // The prompt the tab received is the one on disk.
  assert.ok(body.includes(tab.prompts[tab.prompts.length - 1].text || tab.prompts[tab.prompts.length - 1].prompt));
  await waitFor(base, async () => bridge.output().includes('[Bridge] blocked prompt saved:'), 'saved log line');
});
