'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const {
  platformForModelId,
  normalizePlatformName,
  selectPlatform,
  compareTabs,
  tabReady,
  missingTabMessage,
  parseEnterpriseVariant,
  enterpriseDesiredModel,
  ENTERPRISE_MODEL_VARIANTS,
  parseAiPassVariant,
  resolveAiPassVariant,
  aiPassDesiredModel,
  AIPASS_MODEL_VARIANTS
} = require('../lib/routing');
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

test('AI Pass model ids, platform names, and missing-tab hint route to AI Pass', () => {
  assert.deepEqual(platformForModelId('aipass-web'), { platform: 'AI Pass', explicit: true });
  assert.deepEqual(platformForModelId('ai-pass'), { platform: 'AI Pass', explicit: true });
  assert.equal(normalizePlatformName('aipass'), 'AI Pass');
  assert.match(missingTabMessage('AI Pass'), /no AI Pass tab connected; open https:\/\/de\.aipass\.net\/chat/);
});

test('AI Pass variant ids parse to a desired model with its menu label and route to AI Pass', () => {
  const cases = [
    ['aipass-gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite'],
    ['aipass-deepseek-v4-flash', 'deepseek-v4-flash', 'DeepSeek V4 Flash'],
    ['aipass-auto', 'auto', 'Auto'],
    ['aipass-claude-opus-5.5', 'claude-opus-5.5', 'Claude Opus 5.5'],
    ['aipass-gpt-6-luna', 'gpt-6-luna', 'GPT-6 Luna']
  ];
  for (const [id, variant, label] of cases) {
    const parsed = parseAiPassVariant(id);
    assert.equal(parsed.variant, variant, id);
    assert.equal(parsed.label, label, id);
    assert.equal(parsed.known, true, id);
    assert.equal(aiPassDesiredModel(id), variant, id);
    assert.equal(resolveAiPassVariant({ modelId: id }).variant, variant, id);
    // aipass ids win over the claude/gpt substrings they contain.
    assert.deepEqual(platformForModelId(id), { platform: 'AI Pass', explicit: true }, id);
  }
  assert.equal(AIPASS_MODEL_VARIANTS.length, 26);
  for (const [id] of cases) assert.ok(AIPASS_MODEL_VARIANTS.some((v) => v.id === id), `published variants include ${id}`);
});

test('plain AI Pass ids and non-AI-Pass ids name no variant', () => {
  for (const id of ['aipass-web', 'aipass', 'ai-pass', 'claude-web', 'gpt-6.1-sol', 'gemini-web', undefined, '']) {
    assert.equal(parseAiPassVariant(id), null, `model ${id}`);
    assert.equal(aiPassDesiredModel(id), null, `model ${id}`);
    assert.equal(resolveAiPassVariant({ modelId: id }), null, `model ${id}`);
  }
});

test('resolveAiPassVariant accepts desiredModel labels, routing ids, and objects', () => {
  assert.equal(resolveAiPassVariant({ desiredModel: 'DeepSeek V4 Flash' }).variant, 'deepseek-v4-flash');
  assert.equal(resolveAiPassVariant({ desiredModel: 'DeepSeek V4 Flash' }).label, 'DeepSeek V4 Flash');
  assert.equal(resolveAiPassVariant({ desiredModel: 'aipass-gemini-3.5-flash-lite' }).variant, 'gemini-3.5-flash-lite');
  assert.equal(resolveAiPassVariant({ desiredModel: { variant: 'auto' } }).variant, 'auto');
  assert.equal(resolveAiPassVariant({ desiredModel: 'aipass-web' }), null);
  // An explicit desiredModel wins over the variant named by the model id.
  assert.equal(
    resolveAiPassVariant({ modelId: 'aipass-auto', desiredModel: 'gemini-3.8-flash' }).variant,
    'gemini-3.8-flash'
  );
});

test('model ids that name no platform go to the default', () => {
  for (const id of ['gemini-web', 'gemini-4-hydrogen', 'hydrogen', 'argon', 'whatever-model', undefined, '']) {
    assert.deepEqual(platformForModelId(id), { platform: null, explicit: false }, `model ${id}`);
  }
});

test('enterprise variant ids parse to a desired model with its menu label', () => {
  const cases = [
    ['gemini-enterprise-neon', 'neon', 'Gemini 4 Neon'],
    ['gemini-enterprise-carbon', 'carbon', 'Gemini 4 Carbon'],
    ['gemini-enterprise-hydrogen', 'hydrogen', 'Gemini 4 Hydrogen'],
    ['gemini-enterprise-argon', 'argon', 'Gemini 4 Argon'],
    ['gemini-enterprise-auto', 'auto', 'Auto'],
    ['gemini-enterprise-flash', 'flash', 'Gemini 3.8 Flash'],
    ['gemini-enterprise-3.8-flash', '3.8-flash', 'Gemini 3.8 Flash'],
    ['gemini-enterprise-3.5-flash', '3.5-flash', 'Gemini 3.5 Flash'],
    ['gemini-enterprise-3.1-pro', '3.1-pro', 'Gemini 3.1 Pro · Preview'],
    ['vertex-neon', 'neon', 'Gemini 4 Neon'],
    ['vertex-ai-carbon', 'carbon', 'Gemini 4 Carbon'],
    ['GEMINI-ENTERPRISE-CARBON', 'carbon', 'Gemini 4 Carbon']
  ];
  for (const [id, variant, label] of cases) {
    const parsed = parseEnterpriseVariant(id);
    assert.equal(parsed.variant, variant, id);
    assert.equal(parsed.label, label, id);
    assert.equal(parsed.known, true, id);
    assert.equal(enterpriseDesiredModel(id), variant, id);
    assert.deepEqual(platformForModelId(id), { platform: 'Gemini Enterprise', explicit: true }, id);
  }
  assert.deepEqual(
    ENTERPRISE_MODEL_VARIANTS.map((v) => v.id),
    ['gemini-enterprise-neon', 'gemini-enterprise-carbon', 'gemini-enterprise-hydrogen', 'gemini-enterprise-argon', 'gemini-enterprise-auto']
  );
});

test('plain enterprise ids and non-enterprise ids name no variant', () => {
  for (const id of ['gemini-enterprise', 'enterprise', 'vertex', 'vertex-ai', 'claude-web', 'gemini-web', 'chatgpt-web', undefined, '']) {
    assert.equal(parseEnterpriseVariant(id), null, `model ${id}`);
    assert.equal(enterpriseDesiredModel(id), null, `model ${id}`);
  }
  // An unknown variant still parses (so the extension can fail it with the
  // list of models the page offers) but has no known label.
  const unknown = parseEnterpriseVariant('gemini-enterprise-unobtainium');
  assert.equal(unknown.variant, 'unobtainium');
  assert.equal(unknown.label, null);
  assert.equal(unknown.known, false);
});

test('thread store does not continue a conversation across desired enterprise models', () => {
  const store = new ThreadStore();
  const user = { role: 'user', content: 'Original question' };
  const assistant = { role: 'assistant', content: 'It says hello.' };
  const next = { role: 'user', content: 'Thanks' };

  const p1 = store.plan([user], [], 'Gemini Enterprise', 'neon');
  assert.equal(p1.mode, 'new');
  assert.equal(p1.desiredModel, 'neon');
  store.record(p1, { url: 'https://vertexaisearch.cloud.google/us/home/cid/e1/r/session/s1', platform: 'Gemini Enterprise', reply: { ids: [], text: 'It says hello.' } });

  // Same history + same desired model continues...
  const cont = store.plan([user, assistant, next], [], 'Gemini Enterprise', 'neon');
  assert.equal(cont.mode, 'continue');
  // ...a different desired model starts a new conversation...
  assert.equal(store.plan([user, assistant, next], [], 'Gemini Enterprise', 'carbon').mode, 'new');
  // ...and so does no desired model (plain gemini-enterprise).
  assert.equal(store.plan([user, assistant, next], [], 'Gemini Enterprise').mode, 'new');
  assert.equal(store.plan([user, assistant, next], [], 'Gemini Enterprise', null).mode, 'new');

  // The carbon conversation lives side by side with the neon one.
  const pc = store.plan([user, assistant, next], [], 'Gemini Enterprise', 'carbon');
  store.record(pc, { url: 'https://vertexaisearch.cloud.google/us/home/cid/e1/r/session/s2', platform: 'Gemini Enterprise', reply: { ids: [], text: 'It says hello.' } });
  assert.equal(store.plan([user, assistant, next], [], 'Gemini Enterprise', 'neon').mode, 'continue');
  const summaries = store.summary();
  assert.deepEqual(summaries.map((s) => s.desiredModel).sort(), ['carbon', 'neon']);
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

test('tabReady is false only for ready === false, and compareTabs prefers ready tabs right after busy', () => {
  assert.equal(tabReady(null), true);
  assert.equal(tabReady(undefined), true);
  assert.equal(tabReady({}), true);
  assert.equal(tabReady({ ready: true }), true);
  assert.equal(tabReady({ ready: null }), true);
  assert.equal(tabReady({ ready: false }), false);

  const unreadyVisibleRecent = {
    platform: 'Gemini Enterprise',
    ready: false,
    visibilityState: 'visible',
    focused: true,
    lastFocusedAt: 9999,
    lastUsedAt: 9999,
    lastSeenAt: 9999
  };
  const readyHiddenOld = {
    platform: 'Gemini Enterprise',
    ready: true,
    visibilityState: 'hidden',
    focused: false,
    lastFocusedAt: 1,
    lastUsedAt: 1,
    lastSeenAt: 1
  };
  // Ready beats visibility/focus/recency...
  assert.ok(compareTabs(readyHiddenOld, unreadyVisibleRecent) < 0);
  assert.ok(compareTabs(unreadyVisibleRecent, readyHiddenOld) > 0);
  assert.equal(selectPlatform({ modelId: 'gemini-enterprise', tabs: [unreadyVisibleRecent, readyHiddenOld] }).tab, readyHiddenOld);
  // ...but busy still comes first (ready is compared right after busyDiff).
  const busyReady = { ...readyHiddenOld, busy: true };
  const idleUnready = { ...unreadyVisibleRecent };
  assert.ok(compareTabs(busyReady, idleUnready) > 0, 'busy ready tab loses to idle unready tab');
  assert.equal(selectPlatform({ modelId: 'gemini-enterprise', tabs: [busyReady, idleUnready] }).tab, idleUnready);
  // Tabs with no ready field at all (ready !== false) tie on readiness and
  // fall through to the visibility rule as before.
  const noReadyField = { platform: 'Claude', visibilityState: 'visible', lastSeenAt: 1 };
  assert.equal(tabReady(noReadyField), true);
  assert.ok(compareTabs({ ...noReadyField, visibilityState: 'visible' }, { platform: 'Claude', visibilityState: 'hidden', lastSeenAt: 9999 }) < 0);
});

test('/api/status exposes tabId, busy, title and pageError per tab, logging a pageError once per transition', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;

  const tab = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/ent-status',
    tabId: 42,
    title: 'Error 405',
    pageError: 'http_error',
    ready: false
  });
  t.after(() => tab.ws.close());

  let status = await waitForStatus(base, (s) => s.tabs.some((x) => x.tabId === 42), 'error tab in status');
  let entry = status.tabs.find((x) => x.tabId === 42);
  assert.equal(entry.title, 'Error 405');
  assert.equal(entry.pageError, 'http_error');
  assert.equal(entry.busy, false);
  assert.equal(entry.ready, false);

  // Repeating the same pageError does not log again.
  tab.ws.send(JSON.stringify({ type: 'STATUS', platform: 'Gemini Enterprise', title: 'Error 405', pageError: 'http_error', ready: false }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const countLogs = () => bridge.output().split('pageError: http_error').length - 1;
  assert.equal(countLogs(), 1, `pageError logged once for the transition:\n${bridge.output()}`);

  // While a prompt is in flight the same entry reports busy: true.
  tab.setReplyDelayMs(900);
  const pendingChat = postChat(base, 'gemini-enterprise', 'slow question for status');
  status = await waitForStatus(base, (s) => s.tabs.some((x) => x.tabId === 42 && x.busy && x.inFlight), 'busy tab in status');
  entry = status.tabs.find((x) => x.tabId === 42);
  assert.equal(entry.busy, true);
  const r = await pendingChat;
  assert.equal(r.status, 200, r.text);
  status = await getStatus(base);
  assert.equal(status.tabs.find((x) => x.tabId === 42).busy, false);

  // Clearing and re-reporting the error is a new transition (logged again),
  // and /api/status tracks the cleared/reported values.
  tab.ws.send(JSON.stringify({ type: 'STATUS', platform: 'Gemini Enterprise', title: 'Gemini Enterprise', pageError: null, ready: true }));
  status = await waitForStatus(base, (s) => s.tabs.some((x) => x.tabId === 42 && x.pageError === null), 'pageError cleared');
  assert.equal(status.tabs.find((x) => x.tabId === 42).title, 'Gemini Enterprise');
  tab.ws.send(JSON.stringify({ type: 'STATUS', platform: 'Gemini Enterprise', title: 'Error 405', pageError: 'http_error', ready: false }));
  status = await waitForStatus(base, (s) => s.tabs.some((x) => x.tabId === 42 && x.pageError === 'http_error'), 'pageError reported again');
  assert.equal(countLogs(), 2, `pageError logged again after clearing:\n${bridge.output()}`);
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
  const env = { ...process.env, BRIDGE_THREADS_FILE: 'off', BRIDGE_USAGE_LOG: 'off', BRIDGE_BLOCKED_DIR: 'off', BRIDGE_TAB_WAIT_MS: '800', ...extraEnv };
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

function connectTab(port, { platform, model, url, focused = false, visibilityState, tabId, title, pageError, ready = true }) {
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
          ready,
          ...(tabId !== undefined ? { tabId } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(pageError !== undefined ? { pageError } : {}),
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

test('enterprise variant ids reach the tab as desiredModel, are logged, listed, and split threads', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const { base, port } = bridge;

  const enterprise = await connectTab(port, {
    platform: 'Gemini Enterprise',
    model: 'Gemini Enterprise (Auto)',
    url: 'https://vertexaisearch.cloud.google/us/home/cid/ent-models/r/session/s1'
  });
  t.after(() => enterprise.ws.close());
  await waitForStatus(base, (s) => s.tabs.length === 1, 'enterprise tab connected');

  // /v1/models lists the variants in both shapes.
  const variantIds = ['gemini-enterprise-neon', 'gemini-enterprise-carbon', 'gemini-enterprise-hydrogen', 'gemini-enterprise-argon', 'gemini-enterprise-auto'];
  let models = await (await fetch(`${base}/v1/models`)).json();
  for (const id of variantIds) assert.ok(models.data.some((m) => m.id === id), `openai shape lists ${id}: ${models.data.map((m) => m.id).join(',')}`);
  models = await (await fetch(`${base}/v1/models`, { headers: { 'anthropic-version': '2023-06-01' } })).json();
  for (const id of variantIds) assert.ok(models.data.some((m) => m.id === id), `anthropic shape lists ${id}`);
  const oneModel = await (await fetch(`${base}/v1/models/gemini-enterprise-carbon`)).json();
  assert.equal(oneModel.id, 'gemini-enterprise-carbon');

  const postMessages = async (model, messages) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages })
    });
    return { status: res.status, text: await res.text() };
  };

  // Neon first turn: desiredModel rides along, and the server logs the pick.
  let r = await postMessages('gemini-enterprise-neon', [{ role: 'user', content: 'original question neon' }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(enterprise.prompts.length, 1);
  assert.equal(enterprise.prompts[0].desiredModel, 'neon');
  assert.match(bridge.output(), /model: Gemini 4 Neon \(requested neon\)/);

  // Neon second turn continues the same conversation: only the delta is sent.
  const history = [
    { role: 'user', content: 'original question neon' },
    { role: 'assistant', content: 'reply from Gemini Enterprise' },
    { role: 'user', content: 'follow up neon' }
  ];
  r = await postMessages('gemini-enterprise-neon', history);
  assert.equal(r.status, 200, r.text);
  assert.equal(enterprise.prompts[1].desiredModel, 'neon');
  assert.ok(!enterprise.prompts[1].text.includes('original question neon'), `delta should omit the first question:\n${enterprise.prompts[1].text}`);

  // The same history under carbon must not continue the neon conversation:
  // a fresh chat gets the full transcript.
  r = await postMessages('gemini-enterprise-carbon', [...history, { role: 'assistant', content: 'reply from Gemini Enterprise' }, { role: 'user', content: 'carbon follow up' }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(enterprise.prompts[2].desiredModel, 'carbon');
  assert.ok(enterprise.prompts[2].text.includes('original question neon'), `model switch should resend the full transcript:\n${enterprise.prompts[2].text}`);
  assert.match(bridge.output(), /model: Gemini 4 Carbon \(requested carbon\)/);

  // Plain gemini-enterprise sends no desiredModel (no model change).
  r = await postChat(base, 'gemini-enterprise', 'plain question');
  assert.equal(r.status, 200, r.text);
  assert.equal(enterprise.prompts[3].desiredModel, undefined);

  // vertex- ids carry a variant too, on the OpenAI and Anthropic paths.
  r = await postChat(base, 'vertex-argon', 'vertex question');
  assert.equal(r.status, 200, r.text);
  assert.equal(enterprise.prompts[4].desiredModel, 'argon');

  const anthropicRes = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'gemini-enterprise-hydrogen',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'anthropic hydrogen question' }]
    })
  });
  assert.equal(anthropicRes.status, 200, await anthropicRes.clone().text());
  assert.equal(enterprise.prompts[5].desiredModel, 'hydrogen');
  assert.match(bridge.output(), /model: Gemini 4 Hydrogen \(requested hydrogen\)/);
});
