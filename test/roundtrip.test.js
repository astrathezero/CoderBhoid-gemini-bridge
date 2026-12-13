'use strict';

/**
 * Harness <-> bridge <-> webchat round trip, with a mock extension standing in
 * for the Chrome tab. Checks what an OpenAI-style agent harness sees and what
 * the webchat is sent on each turn.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  }
];

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function post(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', headers: { 'Content-Type': 'application/json' } },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf }));
      }
    );
    req.on('error', reject);
    req.end(data);
  });
}

function getJson(port, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'GET' }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Mock webchat tab: records prompts, answers from a script, tracks the open conversation. */
async function startMockTab(port, opts = {}) {
  const tab = {
    prompts: [],
    replies: [],
    replyDelayMs: 10,
    url: opts.url || 'https://gemini.google.com/app',
    urlPrefix: opts.urlPrefix || 'https://gemini.google.com/app',
    convSeq: 0
  };
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => ws.on('open', r));
  ws.send(
    JSON.stringify({
      type: 'HELLO',
      platform: opts.platform || 'Gemini',
      model: opts.model || 'Gemini Test',
      url: tab.url,
      capabilities: ['threads', 'prompt-ids']
    })
  );
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type !== 'PROMPT') return;
    const thread = msg.thread || { mode: 'current' };
    if (thread.mode === 'new') tab.url = `${tab.urlPrefix}/conv${++tab.convSeq}`;
    else if (thread.mode === 'continue' && thread.url) tab.url = thread.url;
    tab.prompts.push({ text: msg.text, thread, url: tab.url });
    const reply = tab.replies.shift();
    setTimeout(() => {
      if (reply === undefined) ws.send(JSON.stringify({ type: 'ERROR', id: msg.id, message: 'no scripted reply' }));
      else ws.send(JSON.stringify({ type: 'RESPONSE', id: msg.id, text: reply, url: tab.url }));
    }, tab.replyDelayMs);
  });
  tab.close = () => ws.close();
  return tab;
}

async function withBridge(fn, options = {}) {
  // Test files run in parallel and probe-then-bind ports can collide
  // (EADDRINUSE): retry startup on a fresh port instead of sleeping.
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await freePort();
    const bridgeEnv = { ...process.env, BRIDGE_THREADS_FILE: 'off', BRIDGE_USAGE_LOG: 'off', BRIDGE_BLOCKED_DIR: 'off', BRIDGE_TOOL_RETRIES: '1', ...(options.env || {}) };
    if (!options.env || !('BRIDGE_TOOL_STYLE' in options.env)) delete bridgeEnv.BRIDGE_TOOL_STYLE;
    const proc = spawn(process.execPath, [path.join(ROOT, 'cli.js'), '-p', String(port), '--fast'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: bridgeEnv
    });
    let log = '';
    proc.stdout.on('data', (d) => (log += d));
    proc.stderr.on('data', (d) => (log += d));
    let started = false;
    try {
      for (let i = 0; i < 200 && !log.includes('Waiting for browser') && proc.exitCode === null; i++)
        await new Promise((r) => setTimeout(r, 50));
      if (proc.exitCode !== null || !log.includes('Waiting for browser')) {
        throw new Error(`bridge did not start on port ${port}`);
      }
      const tab = await startMockTab(port, options.tab || {});
      await new Promise((r) => setTimeout(r, 100));
      started = true;
      try {
        await fn({ port, tab, getLog: () => log });
      } finally {
        tab.close();
      }
      return;
    } catch (err) {
      if (started || attempt === 4) {
        err.message += `\n--- bridge log ---\n${log}`;
        throw err;
      }
      // Startup race (e.g. port taken by a parallel test file): retry fresh.
    } finally {
      proc.kill();
    }
  }
}

const sys = { role: 'system', content: 'You are OpenBot, a coding agent.' };
const user = { role: 'user', content: 'What is in notes.txt?' };

test('two-turn tool loop: tool call out, tool result back in the same webchat conversation', async () => {
  await withBridge(async ({ port, tab }) => {
    tab.replies.push('I will read it.\n\n```tool_call\n{"name": "read_file", "arguments": {"path": "C:\\\\work\\\\notes.txt"}}\n```');
    const r1 = await post(port, { model: 'gemini-web', messages: [sys, user], tools: TOOLS });
    assert.equal(r1.status, 200);
    const j1 = JSON.parse(r1.body);
    const m1 = j1.choices[0].message;
    assert.equal(j1.choices[0].finish_reason, 'tool_calls');
    assert.equal(m1.content, 'I will read it.');
    assert.equal(m1.tool_calls.length, 1);
    assert.deepEqual(JSON.parse(m1.tool_calls[0].function.arguments), { path: 'C:\\work\\notes.txt' });
    assert.ok(j1.usage && j1.usage.prompt_tokens > 0);
    assert.equal(tab.prompts[0].thread.mode, 'new');
    assert.match(tab.prompts[0].text, /# Tool-calling protocol/);

    // The harness echoes the assistant turn and adds the tool result.
    tab.replies.push('The file says hello.');
    const history = [sys, user, m1, { role: 'tool', tool_call_id: m1.tool_calls[0].id, content: 'hello' }];
    const r2 = await post(port, { model: 'gemini-web', messages: history, tools: TOOLS });
    const j2 = JSON.parse(r2.body);
    assert.equal(j2.choices[0].finish_reason, 'stop');
    assert.equal(j2.choices[0].message.content, 'The file says hello.');
    assert.equal(r2.headers['x-bridge-thread'], 'continue');

    const second = tab.prompts[1];
    assert.equal(second.thread.mode, 'continue');
    assert.equal(second.thread.url, 'https://gemini.google.com/app/conv1');
    assert.match(second.text, /\[Tool Result: read_file \(call_/);
    assert.doesNotMatch(second.text, /OpenBot|What is in notes|Tool-calling protocol/, 'only the delta is sent');
  });
});

test('a side request gets its own conversation and the main one is resumed afterwards', async () => {
  await withBridge(async ({ port, tab }) => {
    tab.replies.push('```tool_call\n{"name":"read_file","arguments":{"path":"a.txt"}}\n```');
    const m1 = JSON.parse((await post(port, { messages: [sys, user], tools: TOOLS })).body).choices[0].message;

    tab.replies.push('Notes question');
    await post(port, { messages: [{ role: 'user', content: 'Write a 3-word title for: What is in notes.txt?' }] });
    assert.equal(tab.prompts[1].thread.mode, 'new');
    assert.equal(tab.prompts[1].text, 'Write a 3-word title for: What is in notes.txt?');

    tab.replies.push('Done.');
    await post(port, {
      messages: [sys, user, m1, { role: 'tool', tool_call_id: m1.tool_calls[0].id, content: 'aaa' }],
      tools: TOOLS
    });
    assert.equal(tab.prompts[2].thread.mode, 'continue');
    assert.equal(tab.prompts[2].thread.url, 'https://gemini.google.com/app/conv1');
  });
});

test('an unusable tool call is sent back to the webchat to fix before the harness sees it', async () => {
  await withBridge(async ({ port, tab }) => {
    tab.replies.push('Reading: {"name":"read_file","arguments":{"path":"C:\\Users\\me\\notes.txt"}}');
    tab.replies.push('```tool_call\n{"name":"read_file","arguments":{"path":"C:\\\\Users\\\\me\\\\notes.txt"}}\n```');
    const j = JSON.parse((await post(port, { messages: [sys, user], tools: TOOLS })).body);
    assert.equal(j.choices[0].finish_reason, 'tool_calls');
    assert.equal(JSON.parse(j.choices[0].message.tool_calls[0].function.arguments).path, 'C:\\Users\\me\\notes.txt');
    assert.equal(tab.prompts.length, 2);
    assert.match(tab.prompts[1].text, /could not use/);
    assert.equal(tab.prompts[1].thread.mode, 'current');
  });
});

test('valid tool calls in a partially broken reply are kept while only the broken one is retried', async () => {
  await withBridge(async ({ port, tab }) => {
    tab.replies.push([
      'Checking first.',
      '```tool_call',
      '{"name":"read_file","arguments":{"path":"a.txt"}}',
      '```',
      '```tool_call',
      '{"name":"read_file","arguments":{"path": }',
      '```'
    ].join('\n'));
    tab.replies.push([
      '```tool_call',
      '{"name":"read_file","arguments":{"path":"b.txt"}}',
      '```'
    ].join('\n'));
    const j = JSON.parse((await post(port, { messages: [sys, user], tools: TOOLS })).body);
    const m = j.choices[0].message;
    assert.equal(j.choices[0].finish_reason, 'tool_calls');
    assert.equal(m.content, 'Checking first.');
    assert.equal(m.tool_calls.length, 2);
    assert.deepEqual(JSON.parse(m.tool_calls[0].function.arguments), { path: 'a.txt' });
    assert.deepEqual(JSON.parse(m.tool_calls[1].function.arguments), { path: 'b.txt' });
    assert.match(tab.prompts[1].text, /Already accepted \(do not repeat\): read_file/);
  });
});

test('streaming: role, content and tool_calls chunks, then finish_reason, usage and [DONE]', async () => {
  await withBridge(async ({ port, tab }) => {
    tab.replies.push('Let me check.\n\n```tool_call\n{"name":"read_file","arguments":{"path":"a.txt"}}\n```');
    const r = await post(port, { messages: [sys, user], tools: TOOLS, stream: true, stream_options: { include_usage: true } });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/event-stream/);
    const events = r.body
      .split('\n\n')
      .filter((e) => e.startsWith('data: '))
      .map((e) => e.slice(6));
    assert.equal(events[events.length - 1], '[DONE]');
    const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
    assert.equal(chunks[0].choices[0].delta.role, 'assistant');
    assert.equal(chunks[1].choices[0].delta.content, 'Let me check.');
    const tc = chunks[2].choices[0].delta.tool_calls[0];
    assert.equal(tc.index, 0);
    assert.equal(tc.function.name, 'read_file');
    assert.equal(chunks[3].choices[0].finish_reason, 'tool_calls');
    assert.ok(chunks[4].usage.total_tokens > 0);
  });
});

test('extension errors come back as HTTP errors, not as an earlier reply', async () => {
  await withBridge(async ({ port }) => {
    // No scripted reply: the mock tab answers with ERROR, as the real one does when nothing new appears.
    const r = await post(port, { messages: [user] });
    assert.equal(r.status, 502);
    assert.match(JSON.parse(r.body).error.message, /no scripted reply/);
  });
});

test('a request routed to a fake Gemini Enterprise tab uses script style and returns tool_calls', async () => {
  await withBridge(
    async ({ port, tab, getLog }) => {
      const entSys = { role: 'system', content: 'You help with my notes.' };
      tab.replyDelayMs = 500;
      tab.replies.push('```tool_call\n{"name": "read_file", "arguments": {"path": "C:\\\\Users\\\\demo\\\\notes.txt"}}\n```');

      const pendingPost = post(port, { model: 'gemini-enterprise', messages: [entSys, user], tools: TOOLS });

      // While the Enterprise tab is still answering, /api/status shows the style.
      for (let i = 0; i < 100 && !tab.prompts.length; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(tab.prompts.length, 1);
      const statusRes = await getJson(port, '/api/status');
      assert.equal(statusRes.status, 200);
      const status = JSON.parse(statusRes.body);
      const entTab = (status.tabs || []).find((t) => t.platform === 'Gemini Enterprise');
      assert.ok(entTab, 'Enterprise tab listed in /api/status');
      assert.equal(entTab.inFlight, true);
      assert.equal(entTab.pending.toolStyle, 'script');
      assert.equal(entTab.pending.style, 'script');
      assert.equal(status.inFlight && status.inFlight.toolStyle, 'script');

      const r = await pendingPost;
      assert.equal(r.status, 200, r.body);
      const j = JSON.parse(r.body);
      assert.equal(j.choices[0].finish_reason, 'tool_calls');
      const message = j.choices[0].message;
      assert.equal(message.tool_calls.length, 1);
      assert.equal(message.tool_calls[0].function.name, 'read_file');
      assert.deepEqual(JSON.parse(message.tool_calls[0].function.arguments), { path: 'C:\\Users\\demo\\notes.txt' });

      const sent = tab.prompts[0].text;
      assert.match(sent, /# Commands my local script supports/);
      assert.match(sent, /```tool_call\n\{"name": "<command>", "arguments": \{ \.\.\. \}\}\n```/);
      assert.match(sent, /### read_file\nRead a file\nParameters \(JSON Schema\):/);
      assert.match(sent, /\[Notes from my app\]:\nYou help with my notes\./);
      assert.doesNotMatch(sent, /Tool-calling protocol|\[System\]|\[Tool Result/);
      assert.doesNotMatch(sent, /\bagent\b|\bharness\b|reasoning engine|built-in|\bconnectors?\b|you cannot|even if your/i);
      assert.match(getLog(), /sending full transcript \(style=script\)/);
    },
    {
      tab: {
        platform: 'Gemini Enterprise',
        model: 'Gemini Enterprise (Auto)',
        url: 'https://vertexaisearch.cloud.google/us/home/cid/test-1',
        urlPrefix: 'https://vertexaisearch.cloud.google/us/home/cid/test-1/r/session'
      }
    }
  );
});

test('BRIDGE_TOOL_STYLE=protocol forces protocol wording even for Gemini Enterprise', async () => {
  await withBridge(
    async ({ port, tab, getLog }) => {
      const entSys = { role: 'system', content: 'You help with my notes.' };
      tab.replies.push('```tool_call\n{"name":"read_file","arguments":{"path":"notes.txt"}}\n```');
      const r = await post(port, { model: 'gemini-enterprise', messages: [entSys, user], tools: TOOLS });
      assert.equal(r.status, 200, r.body);
      assert.equal(JSON.parse(r.body).choices[0].finish_reason, 'tool_calls');
      assert.match(tab.prompts[0].text, /# Tool-calling protocol/);
      assert.match(getLog(), /sending full transcript \(style=protocol\)/);
    },
    {
      env: { BRIDGE_TOOL_STYLE: 'protocol' },
      tab: {
        platform: 'Gemini Enterprise',
        model: 'Gemini Enterprise (Auto)',
        url: 'https://vertexaisearch.cloud.google/us/home/cid/test-1',
        urlPrefix: 'https://vertexaisearch.cloud.google/us/home/cid/test-1/r/session'
      }
    }
  );
});

test('two concurrent requests for the same Gemini Enterprise tab never overlap (per-platform queue)', async () => {
  await withBridge(
    async ({ port, tab }) => {
      tab.replyDelayMs = 600;
      tab.replies.push('first answer', 'second answer');

      const p1 = post(port, { model: 'gemini-enterprise-hydrogen', messages: [{ role: 'user', content: 'Question one' }] });
      const p2 = post(port, { model: 'gemini-enterprise-hydrogen', messages: [{ role: 'user', content: 'Question two' }] });

      // Wait for the first prompt to reach the tab, then give a broken
      // queue ample time to also deliver the second prompt while the
      // first answer is still pending.
      for (let i = 0; i < 100 && !tab.prompts.length; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(tab.prompts.length, 1, 'first prompt should reach the tab');
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(tab.prompts.length, 1, 'second prompt must wait for the first answer (no concurrent prompts on one tab)');

      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1.status, 200, r1.body);
      assert.equal(r2.status, 200, r2.body);
      const contents = [JSON.parse(r1.body).choices[0].message.content, JSON.parse(r2.body).choices[0].message.content].sort();
      assert.deepEqual(contents, ['first answer', 'second answer'], 'each request gets its own answer, never crossed');
      assert.equal(tab.prompts.length, 2);
    },
    {
      tab: {
        platform: 'Gemini Enterprise',
        model: 'Gemini Enterprise (Auto)',
        url: 'https://vertexaisearch.cloud.google/us/home/cid/test-1',
        urlPrefix: 'https://vertexaisearch.cloud.google/us/home/cid/test-1/r/session'
      }
    }
  );
});
