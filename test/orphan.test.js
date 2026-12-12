'use strict';

/**
 * A prompt whose tab socket closes mid-answer: an extension reload fails it
 * fast (503), a navigation that resumes it on a new socket still answers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const HELLO = { type: 'HELLO', platform: 'Gemini', model: 'Gemini Test', url: 'https://gemini.google.com/app', capabilities: ['threads', 'prompt-ids'] };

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
    const req = http.request(
      { host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', headers: { 'Content-Type': 'application/json' } },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve({ status: res.statusCode, body: buf }));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function openTab(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify(HELLO));
  return ws;
}

async function withBridge(fn) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'cli.js'), '-p', String(port), '--fast'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BRIDGE_THREADS_FILE: 'off', BRIDGE_USAGE_LOG: 'off', BRIDGE_BLOCKED_DIR: 'off', BRIDGE_ORPHAN_GRACE_MS: '1000', BRIDGE_TAB_WAIT_MS: '3000' }
  });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  try {
    for (let i = 0; i < 200 && !log.includes('Waiting for browser'); i++) await new Promise((r) => setTimeout(r, 50));
    await fn(port);
  } finally {
    proc.kill();
  }
}

test('a tab reloaded mid-answer fails the prompt fast with a retryable 503', async () => {
  await withBridge(async (port) => {
    const ws = await openTab(port);
    ws.on('message', (raw) => {
      if (JSON.parse(raw).type === 'PROMPT') ws.close();
    });
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    const res = await post(port, { model: 'gemini-web', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.status, 503);
    assert.match(res.body, /closed or reloaded/);
    assert.ok(Date.now() - started < 8000, 'failed within the grace period, not the prompt timeout');
  });
});

test('a prompt resumed after navigation on a new socket still gets its answer', async () => {
  await withBridge(async (port) => {
    const ws = await openTab(port);
    ws.on('message', async (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type !== 'PROMPT') return;
      ws.send(JSON.stringify({ type: 'STATUS', navigatingPromptId: msg.id, platform: 'Gemini' }));
      ws.close();
      // Longer than the orphan grace: navigation gets its own, longer one.
      await new Promise((r) => setTimeout(r, 1500));
      const next = await openTab(port);
      next.send(JSON.stringify({ type: 'STATUS', activePromptId: msg.id, platform: 'Gemini' }));
      next.send(JSON.stringify({ type: 'RESPONSE', id: msg.id, text: 'resumed answer', url: 'https://gemini.google.com/app/c1' }));
    });
    await new Promise((r) => setTimeout(r, 100));
    const res = await post(port, { model: 'gemini-web', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.status, 200, res.body);
    assert.equal(JSON.parse(res.body).choices[0].message.content, 'resumed answer');
  });
});
