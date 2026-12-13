'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const {
  SUGGESTION_ID_TAG,
  QUOTA_ID_TAG,
  QUOTA_RESET_LABEL,
  QUOTA_WAIT_LABEL,
  suggestionsMode,
  suggestionsWaitMs,
  findQuestionTool,
  isSuggestionCallId,
  isQuotaCallId,
  shortLabel,
  buildQuestionArgs,
  buildQuotaQuestionArgs,
  appendSuggestionsText,
  quotaAnswer,
  stripQuotaMessages
} = require('../lib/suggestions');
const { renderMessage } = require('../lib/prompt');

const ROOT = path.join(__dirname, '..');

/* ---------------- unit: suggestionsMode / wait ---------------- */

test('suggestionsMode defaults to question and parses valid values', () => {
  assert.equal(suggestionsMode({}), 'question');
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: 'question' }), 'question');
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: 'text' }), 'text');
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: 'off' }), 'off');
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: ' TEXT ' }), 'text');
});

test('suggestionsMode invalid values fall back to question', () => {
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: 'loud' }), 'question');
  assert.equal(suggestionsMode({ BRIDGE_SUGGESTIONS: '' }), 'question');
  assert.equal(suggestionsMode(null), 'question');
});

test('suggestionsWaitMs defaults, parses and clamps', () => {
  assert.equal(suggestionsWaitMs({}), 2500);
  assert.equal(suggestionsWaitMs({ BRIDGE_SUGGESTIONS_WAIT_MS: '500' }), 500);
  assert.equal(suggestionsWaitMs({ BRIDGE_SUGGESTIONS_WAIT_MS: '99999' }), 10000);
  assert.equal(suggestionsWaitMs({ BRIDGE_SUGGESTIONS_WAIT_MS: '-5' }), 0);
  assert.equal(suggestionsWaitMs({ BRIDGE_SUGGESTIONS_WAIT_MS: 'junk' }), 2500);
});

/* ---------------- unit: findQuestionTool ---------------- */

const QUESTION_PARAMS = {
  type: 'object',
  properties: { questions: { type: 'array', items: { type: 'object' } } },
  required: ['questions']
};

test('findQuestionTool detects the OpenAI function shape', () => {
  assert.equal(findQuestionTool([{ type: 'function', function: { name: 'question', parameters: QUESTION_PARAMS } }]), true);
  assert.equal(findQuestionTool([{ type: 'function', function: { name: 'other', parameters: QUESTION_PARAMS } }]), false);
});

test('findQuestionTool detects bare {name, parameters|input_schema} shapes', () => {
  assert.equal(findQuestionTool([{ name: 'question', parameters: QUESTION_PARAMS }]), true);
  assert.equal(findQuestionTool([{ name: 'question', input_schema: QUESTION_PARAMS }]), true);
});

test('findQuestionTool rejects tools without properties.questions and non-arrays', () => {
  assert.equal(findQuestionTool([{ name: 'question', parameters: { type: 'object', properties: {} } }]), false);
  assert.equal(findQuestionTool([{ name: 'question' }]), false);
  assert.equal(findQuestionTool([]), false);
  assert.equal(findQuestionTool(undefined), false);
  assert.equal(findQuestionTool('question'), false);
});

/* ---------------- unit: call id tags ---------------- */

test('suggestion and quota call id tags', () => {
  assert.equal(SUGGESTION_ID_TAG, 'sugg');
  assert.equal(QUOTA_ID_TAG, 'quota');
  assert.equal(isSuggestionCallId('call_suggabc'), true);
  assert.equal(isSuggestionCallId('toolu_suggabc'), true);
  assert.equal(isSuggestionCallId('call_abc'), false);
  assert.equal(isSuggestionCallId(null), false);
  assert.equal(isQuotaCallId('call_quotaabc'), true);
  assert.equal(isQuotaCallId('toolu_quotaabc'), true);
  assert.equal(isQuotaCallId('call_suggabc'), false);
  assert.equal(isQuotaCallId(undefined), false);
});

/* ---------------- unit: buildQuestionArgs / shortLabel ---------------- */

test('shortLabel keeps short text and cuts long text on a space boundary', () => {
  assert.equal(shortLabel('ต้องการ push commit ขึ้น remote ไหม?'), 'ต้องการ push commit ขึ้น remote ไหม?');
  const long = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda';
  const label = shortLabel(long);
  assert.ok(label.endsWith('…'), label);
  assert.ok(label.length <= 41, label);
  assert.ok(!label.includes(' ' + '…'), 'no trailing space before the ellipsis');
  assert.ok(long.startsWith(label.slice(0, -1)), 'cut is a prefix of the original');
});

test('shortLabel hard-cuts when there is no space boundary', () => {
  const label = shortLabel('x'.repeat(80));
  assert.equal(label, 'x'.repeat(40) + '…');
});

test('buildQuestionArgs carries full text as description with unique labels', () => {
  const long = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';
  const args = buildQuestionArgs([long, long, 'short one', 'short one']);
  assert.equal(args.questions.length, 1);
  const q = args.questions[0];
  assert.equal(q.question, 'Gemini ถามต่อ: เลือกขั้นต่อไป');
  assert.equal(q.header, 'Next step');
  assert.equal(q.multiple, false);
  assert.equal(q.options.length, 4);
  assert.equal(q.options[0].description, long);
  assert.ok(q.options[0].label.endsWith('…'));
  assert.equal(q.options[1].label, `${q.options[0].label} (2)`);
  assert.equal(q.options[2].label, 'short one');
  assert.equal(q.options[3].label, 'short one (2)');
});

/* ---------------- unit: appendSuggestionsText ---------------- */

test('appendSuggestionsText appends the chip list to content', () => {
  assert.equal(
    appendSuggestionsText('the answer', ['a', 'b']),
    'the answer\n\n**คำแนะนำต่อจาก Gemini:**\n- a\n- b'
  );
});

test('appendSuggestionsText handles empty content and no suggestions', () => {
  assert.equal(appendSuggestionsText('', ['a']), '**คำแนะนำต่อจาก Gemini:**\n- a');
  assert.equal(appendSuggestionsText(null, ['a']), '**คำแนะนำต่อจาก Gemini:**\n- a');
  assert.equal(appendSuggestionsText('keep', []), 'keep');
});

/* ---------------- unit: quota helpers ---------------- */

test('buildQuotaQuestionArgs shape and labels', () => {
  const args = buildQuotaQuestionArgs('quota message');
  const q = args.questions[0];
  assert.equal(q.question, 'quota message\n\nล้าง cooldown แล้วส่งใหม่เลยไหม?');
  assert.equal(q.header, 'Quota cooldown');
  assert.equal(q.multiple, false);
  assert.deepEqual(q.options.map((o) => o.label), [QUOTA_RESET_LABEL, QUOTA_WAIT_LABEL]);
  assert.ok(q.options[0].description.includes('ล้าง cooldown'));
  assert.ok(q.options[1].description.includes('รอจนหมด cooldown'));
});

test('quotaAnswer reads only the last message and only quota tool results', () => {
  const at = (content) => [{ role: 'tool', tool_call_id: 'call_quota1', content }];
  assert.equal(quotaAnswer(at(QUOTA_RESET_LABEL)), 'reset');
  assert.equal(quotaAnswer(at('please reset now')), 'reset');
  assert.equal(quotaAnswer(at(QUOTA_WAIT_LABEL)), 'wait');
  assert.equal(quotaAnswer(at('anything else')), 'wait');
  assert.equal(quotaAnswer([{ role: 'tool', tool_call_id: 'call_1', content: 'reset' }]), null);
  assert.equal(quotaAnswer([{ role: 'user', content: 'reset' }]), null);
  assert.equal(quotaAnswer([]), null);
  assert.equal(quotaAnswer(undefined), null);
  // Array-shaped tool content also counts.
  assert.equal(quotaAnswer(at([{ type: 'text', text: QUOTA_RESET_LABEL }])), 'reset');
  // A reset that is not last does not count.
  assert.equal(
    quotaAnswer([
      { role: 'tool', tool_call_id: 'call_quota1', content: 'reset' },
      { role: 'user', content: 'hi' }
    ]),
    null
  );
});

test('stripQuotaMessages drops pure-quota turns and filters mixed calls', () => {
  const quotaCall = { id: 'toolu_quota1', type: 'function', function: { name: 'question', arguments: '{}' } };
  const realCall = { id: 'call_1', type: 'function', function: { name: 'run', arguments: '{}' } };
  const messages = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'quota text', tool_calls: [quotaCall] },
    { role: 'tool', tool_call_id: 'toolu_quota1', content: QUOTA_RESET_LABEL },
    { role: 'assistant', content: 'mixed', tool_calls: [quotaCall, realCall] },
    { role: 'tool', tool_call_id: 'call_1', content: 'done' },
    { role: 'assistant', content: 'plain' }
  ];
  const stripped = stripQuotaMessages(messages);
  assert.equal(stripped.length, 4);
  assert.equal(stripped[0], messages[0]);
  assert.deepEqual(stripped[1].tool_calls, [realCall]);
  assert.equal(stripped[1].content, 'mixed');
  assert.equal(stripped[2], messages[4]);
  assert.equal(stripped[3], messages[5]);
  assert.equal(messages[3].tool_calls.length, 2, 'input not mutated');
  assert.deepEqual(stripQuotaMessages(undefined), []);
});

/* ---------------- unit: renderMessage ---------------- */

test('renderMessage: suggestion tool result renders as a user turn, not script output', () => {
  const rendered = renderMessage(
    { role: 'tool', tool_call_id: 'call_sugg123', content: 'push' },
    { platform: 'Gemini Enterprise', toolStyle: 'script' }
  );
  assert.equal(rendered, '[User]:\npush');
});

test('renderMessage: assistant with only a suggestion call renders its text only', () => {
  const rendered = renderMessage(
    {
      role: 'assistant',
      content: 'done asking',
      tool_calls: [{ id: 'call_sugg123', type: 'function', function: { name: 'question', arguments: '{"questions":[]}' } }]
    },
    { platform: 'Gemini Enterprise', toolStyle: 'script' }
  );
  assert.equal(rendered, '[Assistant]:\ndone asking');
});

test('renderMessage: suggestion call is skipped beside real calls', () => {
  const rendered = renderMessage(
    {
      role: 'assistant',
      content: 'working',
      tool_calls: [
        { id: 'call_sugg123', type: 'function', function: { name: 'question', arguments: '{}' } },
        { id: 'call_9', type: 'function', function: { name: 'run_command', arguments: '{"command":"ls"}' } }
      ]
    },
    { platform: 'Gemini Enterprise', toolStyle: 'script' }
  );
  assert.ok(rendered.includes('tool_call'));
  assert.ok(rendered.includes('run_command'));
  assert.ok(!rendered.includes('"question"'));
});

test('renderMessage: pure quota messages render nothing, mixed quota calls are skipped', () => {
  assert.equal(renderMessage({ role: 'tool', tool_call_id: 'call_quota1', content: 'Reset & retry now' }, {}), '');
  assert.equal(
    renderMessage(
      { role: 'assistant', content: 'quota msg', tool_calls: [{ id: 'toolu_quota1', function: { name: 'question', arguments: '{}' } }] },
      {}
    ),
    ''
  );
  const mixed = renderMessage(
    {
      role: 'assistant',
      content: 'working',
      tool_calls: [
        { id: 'toolu_quota1', function: { name: 'question', arguments: '{}' } },
        { id: 'call_9', function: { name: 'run_command', arguments: '{"command":"ls"}' } }
      ]
    },
    {}
  );
  assert.ok(mixed.includes('run_command'));
  assert.ok(!mixed.includes('"question"'));
});

/* ---------------- integration helpers (as in test/compact.test.js) ---------------- */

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
  const env = {
    ...process.env,
    BRIDGE_THREADS_FILE: 'off',
    BRIDGE_USAGE_LOG: 'off',
    BRIDGE_BLOCKED_DIR: 'off',
    BRIDGE_TAB_WAIT_MS: '800'
  };
  delete env.BRIDGE_DEFAULT_PLATFORM;
  delete env.BRIDGE_REDACT_SECRETS;
  delete env.BRIDGE_POLICY_BLOCK;
  delete env.BRIDGE_SUGGESTIONS;
  delete env.BRIDGE_SUGGESTIONS_WAIT_MS;
  if (!('BRIDGE_QUOTA_COOLDOWN_MS' in extraEnv)) delete env.BRIDGE_QUOTA_COOLDOWN_MS;
  for (const [key, value] of Object.entries(extraEnv)) env[key] = value;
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

/** A fake Enterprise tab whose reply behavior the test can change between requests. */
function connectTab(port, url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const prompts = [];
    let behavior = { text: 'reply from tab' };
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.type !== 'PROMPT') return;
      prompts.push(msg);
      if (behavior.error) {
        ws.send(JSON.stringify({ type: 'ERROR', id: msg.id, url, ...behavior.error }));
      } else {
        ws.send(
          JSON.stringify({
            type: 'RESPONSE',
            id: msg.id,
            text: behavior.text,
            url,
            ...(behavior.suggestions ? { suggestions: behavior.suggestions } : {})
          })
        );
      }
    });
    ws.on('error', () => {});
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'HELLO',
          platform: 'Gemini Enterprise',
          model: 'Gemini Enterprise (Auto)',
          url,
          ready: true,
          focused: true,
          capabilities: ['threads', 'prompt-ids'],
          version: 'test',
          signedIn: true,
          account: 'te***@example.com'
        })
      );
      setTimeout(() => resolve({ ws, prompts, setBehavior: (b) => (behavior = b) }), 100);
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

const TAB_URL = 'https://vertexaisearch.cloud.google/us/home/cid/abc-123/r/session/s-sugg';
const SUGGESTIONS = ['ต้องการ push commit ขึ้น remote ไหม?', 'ต้องการรัน npm run e2e ต่อไหม?'];
const QUESTION_TOOL = {
  type: 'function',
  function: {
    name: 'question',
    description: 'Ask the user a choice',
    parameters: QUESTION_PARAMS
  }
};

async function connectEnterpriseTab(t, bridge, url = TAB_URL) {
  const tab = await connectTab(bridge.port, url);
  t.after(() => tab.ws.close());
  await waitFor(bridge.base, async () => (await getStatus(bridge.base)).tabs.length === 1, 'enterprise tab connected');
  return tab;
}

/* ---------------- integration: suggestions ---------------- */

test('suggestions: question tool offered -> synthesized question call, PROMPT asks for chips', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge);
  tab.setBehavior({ text: 'งานแรกเสร็จแล้ว', suggestions: SUGGESTIONS });

  const r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'do the task' }],
    tools: [QUESTION_TOOL]
  });
  assert.equal(r.status, 200, r.text);
  const message = r.json.choices[0].message;
  assert.equal(r.json.choices[0].finish_reason, 'tool_calls');
  assert.equal(message.tool_calls.length, 1);
  const call = message.tool_calls[0];
  assert.match(call.id, /^call_sugg/);
  assert.equal(call.function.name, 'question');
  const args = JSON.parse(call.function.arguments);
  assert.equal(args.questions[0].options.length, 2);
  assert.deepEqual(args.questions[0].options.map((o) => o.description), SUGGESTIONS);
  assert.equal(tab.prompts.length, 1);
  assert.equal(tab.prompts[0].wantSuggestions, true);
  assert.equal(tab.prompts[0].suggestionsWaitMs, 2500);
});

test('suggestions: no question tool -> text list appended, no tool calls', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-text');
  tab.setBehavior({ text: 'งานแรกเสร็จแล้ว', suggestions: SUGGESTIONS });

  const r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'do the task' }]
  });
  assert.equal(r.status, 200, r.text);
  const message = r.json.choices[0].message;
  assert.equal(r.json.choices[0].finish_reason, 'stop');
  assert.ok(!message.tool_calls || !message.tool_calls.length);
  assert.ok(
    message.content.endsWith(`**คำแนะนำต่อจาก Gemini:**\n- ${SUGGESTIONS[0]}\n- ${SUGGESTIONS[1]}`),
    message.content
  );
});

test('suggestions: BRIDGE_SUGGESTIONS=off -> content unchanged, PROMPT has no wantSuggestions', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge({ BRIDGE_SUGGESTIONS: 'off' });
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-off');
  tab.setBehavior({ text: 'plain reply', suggestions: SUGGESTIONS });

  const r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'do the task' }],
    tools: [QUESTION_TOOL]
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'plain reply');
  assert.equal(tab.prompts.length, 1);
  assert.equal(tab.prompts[0].wantSuggestions, undefined);
});

test('suggestions: a reply with a real tool call gets no synthesized call and no list', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-real');
  const weatherTool = {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
    }
  };
  tab.setBehavior({
    text: '```tool_call\n{"name":"get_weather","arguments":{"city":"Bangkok"}}\n```',
    suggestions: SUGGESTIONS
  });

  const r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'weather in Bangkok?' }],
    tools: [QUESTION_TOOL, weatherTool]
  });
  assert.equal(r.status, 200, r.text);
  const message = r.json.choices[0].message;
  assert.equal(message.tool_calls.length, 1);
  assert.equal(message.tool_calls[0].function.name, 'get_weather');
  assert.ok(!(message.content || '').includes('คำแนะนำต่อจาก Gemini'));
});

test('suggestions: follow-up renders the chip answer as [User] in a continue delta', { timeout: 60000 }, async (t) => {
  const bridge = await startBridge();
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-follow');
  tab.setBehavior({ text: 'งานแรกเสร็จแล้ว', suggestions: SUGGESTIONS });

  const first = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'do the task' }],
    tools: [QUESTION_TOOL]
  });
  assert.equal(first.status, 200, first.text);
  const suggCall = first.json.choices[0].message.tool_calls[0];

  tab.setBehavior({ text: 'pushedแล้ว' });
  const second = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [
      { role: 'user', content: 'do the task' },
      { role: 'assistant', content: 'งานแรกเสร็จแล้ว', tool_calls: [suggCall] },
      { role: 'tool', tool_call_id: suggCall.id, content: 'push' }
    ],
    tools: [QUESTION_TOOL]
  });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.choices[0].message.content, 'pushedแล้ว');
  assert.equal(tab.prompts.length, 2);
  assert.equal(tab.prompts[1].thread.mode, 'continue');
  assert.equal(second.headers.get('x-bridge-thread'), 'continue');
  assert.ok(tab.prompts[1].text.includes('[User]:\npush'), tab.prompts[1].text);
  assert.ok(!tab.prompts[1].text.includes('[Script output: question'), tab.prompts[1].text);
});

const ANTHROPIC_HEADERS = { 'x-api-key': 'anything', 'anthropic-version': '2023-06-01' };

/* ---------------- integration: quota cooldown question ---------------- */

const THAI_QUOTA = 'ถึงขีดจำกัดโควต้าของผู้ใช้แล้ว: คุณใช้งานฟีเจอร์นี้ถึงขีดจำกัดการใช้งานต่อวันแล้ว';

test('quota: question button while blocked, wait keeps waiting, reset clears and continues', { timeout: 90000 }, async (t) => {
  const bridge = await startBridge({ BRIDGE_QUOTA_COOLDOWN_MS: '1800000' });
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-quota');

  // Turn 1 succeeds and records a thread.
  tab.setBehavior({ text: 'first reply' });
  let r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: [{ role: 'user', content: 'original task' }]
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(tab.prompts.length, 1);

  // Turn 2 hits the quota card: typed, then a 429, cooldown starts.
  const turn2 = [
    { role: 'user', content: 'original task' },
    { role: 'assistant', content: 'first reply' },
    { role: 'user', content: 'next task' }
  ];
  tab.setBehavior({ error: { message: THAI_QUOTA, errorType: 'quota_exceeded', code: 'quota_exceeded' } });
  r = await postJson(bridge.base, '/v1/chat/completions', { model: 'gemini-enterprise', messages: turn2 });
  assert.equal(r.status, 429, r.text);
  assert.equal(tab.prompts.length, 2);

  // (a) Retried with a question tool: 200 quota question call, no PROMPT sent.
  r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: turn2,
    tools: [QUESTION_TOOL]
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].finish_reason, 'tool_calls');
  const quotaMessage = r.json.choices[0].message;
  assert.match(quotaMessage.content, /daily quota reached; not sending until \d{2}:\d{2}/);
  assert.equal(quotaMessage.tool_calls.length, 1);
  const quotaCall = quotaMessage.tool_calls[0];
  assert.match(quotaCall.id, /^call_quota/);
  assert.equal(quotaCall.function.name, 'question');
  const quotaArgs = JSON.parse(quotaCall.function.arguments);
  assert.deepEqual(quotaArgs.questions[0].options.map((o) => o.label), [QUOTA_RESET_LABEL, QUOTA_WAIT_LABEL]);
  assert.equal(tab.prompts.length, 2, 'no PROMPT while blocked');

  // (d) Without a question tool it is still the plain 429.
  r = await postJson(bridge.base, '/v1/chat/completions', { model: 'gemini-enterprise', messages: turn2 });
  assert.equal(r.status, 429, r.text);
  assert.equal(r.json.error.code, 'quota_exceeded');
  assert.equal(tab.prompts.length, 2);

  const withQuotaAnswer = (answer) => [
    ...turn2,
    { role: 'assistant', content: quotaMessage.content, tool_calls: [quotaCall] },
    { role: 'tool', tool_call_id: quotaCall.id, content: answer }
  ];

  // (c) Keep waiting: 200 text, no PROMPT sent.
  r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: withQuotaAnswer(QUOTA_WAIT_LABEL),
    tools: [QUESTION_TOOL]
  });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.choices[0].message.content, /^โอเค รอจนถึง \d{2}:\d{2}$/);
  assert.ok(!r.json.choices[0].message.tool_calls || !r.json.choices[0].message.tool_calls.length);
  assert.equal(tab.prompts.length, 2, 'wait must not reach the extension');

  // (b) Reset & retry now: cooldown cleared, PROMPT sent, no quota exchange in it.
  tab.setBehavior({ text: 'after reset reply' });
  r = await postJson(bridge.base, '/v1/chat/completions', {
    model: 'gemini-enterprise',
    messages: withQuotaAnswer(QUOTA_RESET_LABEL),
    tools: [QUESTION_TOOL]
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.choices[0].message.content, 'after reset reply');
  assert.equal(tab.prompts.length, 3, 'reset request is typed again');
  const sent = tab.prompts[2];
  assert.equal(sent.thread.mode, 'continue', 'stripped retry matches the existing thread');
  assert.ok(!sent.text.includes(QUOTA_RESET_LABEL), sent.text);
  assert.ok(!sent.text.includes('Quota cooldown'), sent.text);
  assert.ok(!sent.text.includes('ล้าง cooldown'), sent.text);
  assert.ok(!sent.text.includes('daily quota reached; not sending until'), sent.text);
  await waitFor(
    bridge.base,
    async () => bridge.output().includes('[Bridge] quota cooldown cleared from the harness'),
    'quota cleared log line'
  );
});

test('quota: Anthropic handler answers with a toolu_ quota question and honors wait', { timeout: 90000 }, async (t) => {
  const bridge = await startBridge({ BRIDGE_QUOTA_COOLDOWN_MS: '1800000' });
  t.after(() => stopBridge(bridge));
  const tab = await connectEnterpriseTab(t, bridge, TAB_URL + '-quota-anthropic');
  const anthropicQuestionTool = { name: 'question', description: 'Ask the user a choice', input_schema: QUESTION_PARAMS };

  tab.setBehavior({ error: { message: THAI_QUOTA, errorType: 'quota_exceeded', code: 'quota_exceeded' } });
  let r = await postJson(
    bridge.base,
    '/v1/chat/completions',
    { model: 'gemini-enterprise', messages: [{ role: 'user', content: 'again' }] },
    ANTHROPIC_HEADERS
  );
  assert.equal(r.status, 429, r.text);
  assert.equal(tab.prompts.length, 1);

  r = await postJson(
    bridge.base,
    '/v1/messages',
    {
      model: 'gemini-enterprise',
      max_tokens: 512,
      messages: [{ role: 'user', content: 'again' }],
      tools: [anthropicQuestionTool]
    },
    ANTHROPIC_HEADERS
  );
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.stop_reason, 'tool_use', r.text);
  const toolUse = r.json.content.find((b) => b.type === 'tool_use');
  assert.ok(toolUse, r.text);
  assert.equal(toolUse.name, 'question');
  assert.match(toolUse.id, /^toolu_quota/);
  assert.equal(tab.prompts.length, 1, 'no PROMPT while blocked');

  const quotaText = r.json.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  r = await postJson(
    bridge.base,
    '/v1/messages',
    {
      model: 'gemini-enterprise',
      max_tokens: 512,
      messages: [
        { role: 'user', content: 'again' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: quotaText },
            { type: 'tool_use', id: toolUse.id, name: 'question', input: toolUse.input }
          ]
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: QUOTA_WAIT_LABEL }] }
      ],
      tools: [anthropicQuestionTool]
    },
    ANTHROPIC_HEADERS
  );
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.stop_reason, 'end_turn', r.text);
  const text = r.json.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  assert.match(text, /^โอเค รอจนถึง \d{2}:\d{2}$/);
  assert.equal(tab.prompts.length, 1, 'wait must not reach the extension');
});
