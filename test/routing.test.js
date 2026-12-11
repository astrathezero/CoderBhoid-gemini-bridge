'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const { platformForModelId, selectPlatform, missingTabMessage } = require('../lib/routing');
const { ThreadStore } = require('../lib/threads');

const ROOT = path.join(__dirname, '..');

/* ---------------- pure routing rules ---------------- */

test('model ids route to the platform they name', () => {
  assert.deepEqual(platformForModelId('gemini-enterprise'), { platform: 'Gemini Enterprise', explicit: true });
  assert.deepEqual(platformForModelId('vertex-ai-search'), { platform: 'Gemini Enterprise', explicit: true });
  assert.deepEqual(platformForModelId('claude-web'), { platform: 'Claude', explicit: true });
  assert.deepEqual(platformForModelId('claude-opus-5-5'), { platform: 'Claude', explicit: true });
  assert.deepEqual(platformForModelId('fable-5.5'), { platform: 'Claude', explicit: true });
  assert.deepEqual(platformForModelId('some-sonnet-build'), { platform: 'Claude', explicit: true });
  assert.deepEqual(platformForModelId('gpt-6.1-sol'), { platform: 'ChatGPT', explicit: true });
  assert.deepEqual(platformForModelId('chatgpt-web'), { platform: 'ChatGPT', explicit: true });
});

test('model ids that name no platform go to the default', () => {
  for (const id of ['gemini-web', 'gemini-4-hydrogen', 'hydrogen', 'argon', 'whatever-model', undefined, '']) {
    assert.deepEqual(platformForModelId(id), { platform: null, explicit: false }, `model ${id}`);
  }
});

test('missing explicit platform is reported, with the URL to open', () => {
  const tabs = [{ platform: 'Claude', lastSeenAt: 1 }];
  const sel = selectPlatform({ modelId: 'gemini-enterprise', tabs });
  assert.equal(sel.platform, 'Gemini Enterprise');
  assert.equal(sel.tab, null);
  assert.equal(sel.explicit, true);
  assert.match(missingTabMessage(sel.platform), /no Gemini Enterprise tab connected/);
  assert.match(missingTabMessage(sel.platform), /vertexaisearch\.cloud\.google\/<…>\/home\/cid\/<cid>/);
});

test('default platform: env wins, then most recently used/focused, then any tab', () => {
  const tabs = [
    { platform: 'Claude', lastUsedAt: 100, lastFocusedAt: 0, lastSeenAt: 300 },
    { platform: 'Gemini Enterprise', lastUsedAt: 200, lastFocusedAt: 0, lastSeenAt: 200 }
  ];
  // Most recently used wins over most recently seen.
  assert.equal(selectPlatform({ modelId: 'unknown', tabs }).tab.platform, 'Gemini Enterprise');
  // Env default beats recency when that tab is connected.
  assert.equal(selectPlatform({ modelId: 'unknown', tabs, defaultPlatformEnv: 'Claude' }).tab.platform, 'Claude');
  // Env default that is not connected falls through to recency.
  assert.equal(selectPlatform({ modelId: 'unknown', tabs, defaultPlatformEnv: 'ChatGPT' }).tab.platform, 'Gemini Enterprise');
  // Focus counts as activity too.
  const focused = [
    { platform: 'Claude', lastUsedAt: 0, lastFocusedAt: 500, lastSeenAt: 100 },
    { platform: 'Gemini Enterprise', lastUsedAt: 200, lastFocusedAt: 0, lastSeenAt: 900 }
  ];
  assert.equal(selectPlatform({ modelId: undefined, tabs: focused }).tab.platform, 'Claude');
  // Nothing used or focused: any connected tab will do.
  const fresh = [
    { platform: 'Claude', lastSeenAt: 10 },
    { platform: 'ChatGPT', lastSeenAt: 20 }
  ];
  assert.equal(selectPlatform({ tabs: fresh }).tab.platform, 'ChatGPT');
  // And no tabs at all resolves to nothing.
  assert.equal(selectPlatform({ tabs: [] }).tab, null);
});

test('routing prefers a visible idle tab, and a hidden idle tab over a busy visible one', () => {
  const hiddenMostRecentEnt = {
    platform: 'Gemini Enterprise',
    visibilityState: 'hidden',
    focused: false,
    lastUsedAt: 9999,
    lastFocusedAt: 9999,
    lastSeenAt: 9999
  };
  const visibleIdleEnt = {
    platform: 'Gemini Enterprise',
    visibilityState: 'visible',
    focused: false,
    lastUsedAt: 1,
    lastFocusedAt: 0,
    lastSeenAt: 1
  };
  // Same platform: visible idle wins even though the hidden tab was used and
  // focused much more recently.
  assert.equal(
    selectPlatform({ modelId: 'gemini-enterprise', tabs: [hiddenMostRecentEnt, visibleIdleEnt] }).tab,
    visibleIdleEnt
  );

  const busyVisibleEnt = { ...visibleIdleEnt, busy: true, lastUsedAt: 9999, lastFocusedAt: 9999 };
  const hiddenIdleEnt = { ...hiddenMostRecentEnt, busy: false, lastUsedAt: 2, lastFocusedAt: 0 };
  // Busy visible loses to hidden idle: the busy tab would reject the prompt.
  assert.equal(
    selectPlatform({ modelId: 'gemini-enterprise', tabs: [busyVisibleEnt, hiddenIdleEnt] }).tab,
    hiddenIdleEnt
  );
  // The busy flag also arrives as inFlight on live tab records.
  const busyVisibleInFlight = { ...visibleIdleEnt, busy: undefined, inFlight: true, lastUsedAt: 9999 };
  assert.equal(
    selectPlatform({ platformHint: 'Gemini Enterprise', tabs: [busyVisibleInFlight, hiddenIdleEnt] }).tab,
    hiddenIdleEnt
  );

  // The default-platform choice applies the same preference across platforms.
  const visibleIdleClaude = {
    platform: 'Claude',
    visibilityState: 'visible',
    lastUsedAt: 1,
    lastFocusedAt: 0,
    lastSeenAt: 1
  };
  assert.equal(selectPlatform({ tabs: [hiddenMostRecentEnt, visibleIdleClaude] }).tab, visibleIdleClaude);

  // Within idle+visible tabs, most recently focused beats most recently used.
  const focusedEarlierUsedLater = {
    platform: 'Gemini Enterprise',
    visibilityState: 'visible',
    lastFocusedAt: 100,
    lastUsedAt: 9000,
    lastSeenAt: 9000
  };
  const focusedLaterUsedEarlier = {
    platform: 'Gemini Enterprise',
    visibilityState: 'visible',
    lastFocusedAt: 200,
    lastUsedAt: 1,
    lastSeenAt: 1
  };
  assert.equal(
    selectPlatform({ modelId: 'gemini-enterprise', tabs: [focusedEarlierUsedLater, focusedLaterUsedEarlier] }).tab,
    focusedLaterUsedEarlier
  );
});

test('thread store does not continue a conversation across platforms', () => {
  const store = new ThreadStore();
  const sys = { role: 'system', content: 'You are OpenBot.' };
  const user = { role: 'user', content: 'What is in notes.txt?' };
  const assistant = { role: 'assistant', content: 'It says hello.' };
  const next = { role: 'user', content: 'Thanks' };

  const p1 = store.plan([sys, user], [], 'Claude');
  store.record(p1, { url: 'https://claude.ai/chat/1', platform: 'Claude', reply: { ids: [], text: 'It says hello.' } });

  // The same history on another platform must open a new conversation there.
  assert.equal(store.plan([sys, user, assistant, next], [], 'Gemini Enterprise').mode, 'new');
  // ...while on Claude it continues.
  const continued = store.plan([sys, user, assistant, next], [], 'Claude');
  assert.equal(continued.mode, 'continue');
  assert.equal(continued.thread.platform, 'Claude');
});

/* ---------------- bridge subprocess with fake tabs ---------------- */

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
  const env = { ...process.env, BRIDGE_TAB_WAIT_MS: '800', ...extraEnv };
  delete env.BRIDGE_DEFAULT_PLATFORM;
  if (extraEnv.BRIDGE_DEFAULT_PLATFORM) env.BRIDGE_DEFAULT_PLATFORM = extraEnv.BRIDGE_DEFAULT_PLATFORM;
  let lastOutput = '';
  // Test files run in parallel and probe-then-bind ports can collide
  // (EADDRINUSE): retry startup on a fresh port instead of sleeping.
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
    let started = false;
    for (;;) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`${base}/api/status`);
        if (res.ok && child.exitCode === null) {
          started = true;
          break;
        }
      } catch {}
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (started) return { child, port, base, output: () => output };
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

async function waitForStatus(base, predicate, label) {
  const deadline = Date.now() + 5000;
  let status;
  for (;;) {
    status = await getStatus(base);
    if (predicate(status)) return status;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}; last status: ${JSON.stringify(status.tabs)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function connectTab(port, { platform, model, url, focused = false, visibilityState }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const prompts = [];
    let replyDelayMs = 0;
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.type !== 'PROMPT') return;
      prompts.push(msg);
      const respond = () =>
        ws.send(JSON.stringify({ type: 'RESPONSE', id: msg.id, text: `reply from ${platform}`, url }));
      if (replyDelayMs > 0) setTimeout(respond, replyDelayMs);
      else respond();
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
          focused,
          visibilityState,
          capabilities: ['threads', 'prompt-ids'],
          version: 'test',
          signedIn: true,
          account: 'te***@example.com'
        })
      );
      setTimeout(() => resolve({ ws, prompts, setReplyDelayMs: (ms) => (replyDelayMs = ms) }), 100);
    });
    ws.on('error', reject);
  });
}

async function postChat(base, model, content = 'hello') {
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }] })
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

test('two tabs stay connected at once and model ids route to the right tab', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;

  const claude = await connectTab(port, {
    platform: 'Claude',
    model: 'Claude Opus 4.5',
    url: 'https://claude.ai/new?session=secret-token',
    focused: true
  });
  t.after(() => claude.ws.close());
  const enterprise = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/abc-123/r/session/s9?foo=bar'
  });
  t.after(() => enterprise.ws.close());

  // Both tabs registered side by side; the Enterprise tab connecting did not
  // displace Claude (and vice versa).
  let status = await waitForStatus(base, (s) => s.tabs.length === 2, 'both tabs connected');
  assert.deepEqual(
    status.tabs.map((x) => x.platform).sort(),
    ['Claude', 'Gemini Enterprise']
  );
  const entTab = status.tabs.find((x) => x.platform === 'Gemini Enterprise');
  assert.equal(entTab.url, 'https://vertexaisearch.cloud.google/us/home/cid/abc-123/r/session/s9');
  assert.ok(!entTab.url.includes('foo=bar'), 'tab url has no query string');
  const claudeTab = status.tabs.find((x) => x.platform === 'Claude');
  assert.equal(claudeTab.url, 'https://claude.ai/new');
  assert.equal(claudeTab.inFlight, false);

  // /v1/models publishes one routing id per connected platform.
  const modelsRes = await fetch(`${base}/v1/models`);
  const models = await modelsRes.json();
  const modelIds = models.data.map((m) => m.id);
  assert.ok(modelIds.includes('gemini-enterprise'), modelIds.join(','));
  assert.ok(modelIds.includes('claude-web'), modelIds.join(','));
  assert.ok(modelIds.includes('gemini-4-hydrogen'), 'legacy ids still listed');

  // gemini-enterprise -> the Enterprise tab only.
  let r = await postChat(base, 'gemini-enterprise', 'question for enterprise');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'reply from Gemini Enterprise');
  assert.equal(enterprise.prompts.length, 1);
  assert.equal(claude.prompts.length, 0);

  // claude-web -> the Claude tab only.
  r = await postChat(base, 'claude-web', 'question for claude');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'reply from Claude');
  assert.equal(claude.prompts.length, 1);
  assert.equal(enterprise.prompts.length, 1);

  // Both are still connected afterwards (no flip-flopping between tabs).
  status = await getStatus(base);
  assert.deepEqual(
    status.tabs.map((x) => x.platform).sort(),
    ['Claude', 'Gemini Enterprise']
  );

  // Unknown model id -> the default platform (most recently used: Claude).
  r = await postChat(base, 'some-unknown-model', 'whoever is default');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'reply from Claude');
  assert.equal(claude.prompts.length, 2);
  assert.equal(enterprise.prompts.length, 1);
  // Top-level status fields describe that same default tab.
  status = await getStatus(base);
  assert.equal(status.platform, 'Claude');
  assert.equal(status.model, 'Claude Opus 4.5');
  assert.equal(status.defaultPlatform, 'Claude');

  // A platform with no tab: 503 naming the tab to open, no silent fallback.
  r = await postChat(base, 'chatgpt-web', 'anyone there?');
  assert.equal(r.status, 503, r.text);
  assert.match(r.json.error.message, /no ChatGPT tab connected/);
  assert.match(r.json.error.message, /chatgpt\.com/);
  assert.equal(claude.prompts.length, 2);
  assert.equal(enterprise.prompts.length, 1);

  // Queues are per platform: a slow Enterprise tab does not block Claude.
  enterprise.setReplyDelayMs(500);
  const completionOrder = [];
  const entDone = postChat(base, 'gemini-enterprise', 'slow question').then((res) => {
    completionOrder.push('enterprise');
    return res;
  });
  const claudeDone = postChat(base, 'claude-web', 'fast question').then((res) => {
    completionOrder.push('claude');
    return res;
  });
  const [entRes, claudeRes] = await Promise.all([entDone, claudeDone]);
  assert.equal(entRes.status, 200, entRes.text);
  assert.equal(claudeRes.status, 200, claudeRes.text);
  assert.deepEqual(completionOrder, ['claude', 'enterprise']);

  // Closing the Enterprise tab removes only that tab...
  enterprise.ws.close();
  status = await waitForStatus(base, (s) => s.tabs.length === 1 && s.tabs[0].platform === 'Claude', 'enterprise tab gone');
  assert.equal(status.connected, true);

  // ...and asking for it now fails with the Enterprise-specific 503 instead
  // of silently landing in the Claude tab.
  const claudeBefore = claude.prompts.length;
  r = await postChat(base, 'gemini-enterprise', 'are you there?');
  assert.equal(r.status, 503, r.text);
  assert.match(r.json.error.message, /no Gemini Enterprise tab connected; open https:\/\/vertexaisearch\.cloud\.google\/<…>\/home\/cid\/<cid>/);
  assert.equal(claude.prompts.length, claudeBefore);
});

test('BRIDGE_DEFAULT_PLATFORM picks the default tab for unknown model ids', { timeout: 30000 }, async (t) => {
  const bridge = await startBridge({ BRIDGE_DEFAULT_PLATFORM: 'Gemini Enterprise' });
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;

  const claude = await connectTab(port, { platform: 'Claude', model: 'Claude Sonnet', url: 'https://claude.ai/new' });
  t.after(() => claude.ws.close());
  const enterprise = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/xyz'
  });
  t.after(() => enterprise.ws.close());
  await waitForStatus(base, (s) => s.tabs.length === 2, 'both tabs connected');

  // Use Claude first so recency alone would pick Claude...
  let r = await postChat(base, 'claude-web', 'use claude');
  assert.equal(r.status, 200, r.text);
  assert.equal(claude.prompts.length, 1);

  // ...but the env default wins for ids that name no platform.
  r = await postChat(base, 'hydrogen', 'default please');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'reply from Gemini Enterprise');
  assert.equal(enterprise.prompts.length, 1);
  assert.equal(claude.prompts.length, 1);
});

test('visible tab is preferred over a hidden one; a prompt sent only to a hidden tab warns once', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;

  const hidden = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/hidden-1',
    focused: false,
    visibilityState: 'hidden'
  });
  t.after(() => hidden.ws.close());
  const visible = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/visible-1',
    focused: false,
    visibilityState: 'visible'
  });
  t.after(() => visible.ws.close());

  // The hidden tab reports most recently, so recency alone would pick it...
  hidden.ws.send(JSON.stringify({ type: 'STATUS', platform: 'Gemini Enterprise', visibilityState: 'hidden', focused: false }));
  await new Promise((res) => setTimeout(res, 150));
  let r = await postChat(base, 'gemini-enterprise', 'first');
  assert.equal(r.status, 200, r.text);
  assert.equal(visible.prompts.length, 1, 'visible tab gets the request, not the most recently used hidden one');
  assert.equal(hidden.prompts.length, 0);
  // ...and /api/status reports each tab's visibilityState.
  let status = await getStatus(base);
  const byUrl = Object.fromEntries(status.tabs.map((x) => [x.url, x]));
  assert.equal(byUrl['https://vertexaisearch.cloud.google/us/home/cid/hidden-1'].visibilityState, 'hidden');
  assert.equal(byUrl['https://vertexaisearch.cloud.google/us/home/cid/visible-1'].visibilityState, 'visible');

  // With only the hidden tab left, the prompt still goes there — and warns:
  // once in the server console, and in the in-flight entry of /api/status.
  visible.ws.close();
  await waitForStatus(base, (s) => s.tabs.length === 1 && s.tabs[0].visibilityState === 'hidden', 'only the hidden tab connected');
  hidden.setReplyDelayMs(700);
  const pendingChat = postChat(base, 'gemini-enterprise', 'slow hidden question');
  status = await waitForStatus(
    base,
    (s) => s.tabs.some((x) => x.inFlight && x.pending && x.pending.hiddenWarning),
    'hidden in-flight warning visible in /api/status'
  );
  const hiddenTab = status.tabs.find((x) => x.visibilityState === 'hidden');
  assert.match(hiddenTab.pending.hiddenWarning, /target tab is hidden; keep the Gemini Enterprise tab visible \(own window\) for full speed/);
  assert.equal(status.inFlight.hiddenWarning, hiddenTab.pending.hiddenWarning);

  r = await pendingChat;
  assert.equal(r.status, 200, r.text);
  assert.equal(hidden.prompts.length, 1);
  const warningCount = bridge.output().split('target tab is hidden; keep the Gemini Enterprise tab visible (own window) for full speed').length - 1;
  assert.equal(warningCount, 1, `hidden-tab warning logged exactly once, bridge log:\n${bridge.output()}`);
});
