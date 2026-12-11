'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const usage = require('../lib/usage');
const anthropic = require('../lib/anthropic');

const chars = (n) => 'x'.repeat(n);

test('new thread kept for continuation counts the transcript as cache write', () => {
  const u = usage.computeUsage({ fullText: chars(400), sentText: chars(400), threadMode: 'new', recorded: true, replies: [chars(80)] });
  assert.equal(u.cache_creation_input_tokens, 100);
  assert.equal(u.cache_read_input_tokens, 0);
  assert.equal(u.input_tokens, 0);
  assert.equal(u.output_tokens, 20);
  assert.equal(u.sent_tokens, 100);
});

test('continued thread counts what the webchat already held as cache read', () => {
  const u = usage.computeUsage({ fullText: chars(4000), sentText: chars(400), threadMode: 'continue', recorded: true, replies: [chars(40)] });
  assert.equal(u.cache_read_input_tokens, 900);
  assert.equal(u.input_tokens, 100);
  assert.equal(u.cache_creation_input_tokens, 0);
  assert.equal(u.transcript_tokens, 1000);
});

test('current-thread mode has no cache; fix prompts and their replies are counted', () => {
  const u = usage.computeUsage({
    fullText: chars(400),
    sentText: chars(400),
    threadMode: 'current',
    fixPrompts: [chars(40)],
    replies: [chars(40), chars(40)]
  });
  assert.equal(u.input_tokens, 100);
  assert.equal(u.cache_read_input_tokens + u.cache_creation_input_tokens, 0);
  assert.equal(u.output_tokens, 20);
  assert.equal(u.sent_tokens, 110);
  assert.equal(u.fix_tokens, 10);
});

test('OpenAI and Anthropic usage shapes', () => {
  const u = usage.computeUsage({ fullText: chars(4000), sentText: chars(400), threadMode: 'continue', replies: [chars(40)] });
  assert.deepEqual(usage.toOpenAIUsage(u), {
    prompt_tokens: 1000,
    completion_tokens: 10,
    total_tokens: 1010,
    prompt_tokens_details: { cached_tokens: 900 }
  });
  assert.deepEqual(usage.toAnthropicUsage(u), {
    input_tokens: 100,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 900,
    output_tokens: 10
  });
});

test('Anthropic message_delta carries the cache split when present', () => {
  const ev = anthropic.messageDeltaEvent({
    stop_reason: 'end_turn',
    usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 0, output_tokens: 3 }
  });
  assert.deepEqual(ev.usage, { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 7, output_tokens: 3 });
  assert.deepEqual(anthropic.messageDeltaEvent({ usage: { output_tokens: 3 } }).usage, { output_tokens: 3 });
});

test('recorder keeps totals per platform and model and appends JSONL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const file = path.join(dir, 'sub', 'usage.jsonl');
  const rec = new usage.UsageRecorder({ filePath: file });
  const u = usage.computeUsage({ fullText: chars(400), sentText: chars(400), replies: [chars(40)] });
  rec.record({ source: 'openai', platform: 'Gemini', model: 'gemini-web', usage: u });
  rec.record({ source: 'anthropic', platform: 'Gemini', model: 'neon', usage: u });
  const s = rec.summary();
  assert.equal(s.totals.requests, 2);
  assert.equal(s.totals.input_tokens, 200);
  assert.equal(s.by_platform.Gemini.output_tokens, 20);
  assert.equal(s.by_model.neon.requests, 1);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].model, 'neon');
  assert.equal(lines[0].usage.output_tokens, 10);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('BRIDGE_USAGE_LOG resolution', () => {
  assert.equal(usage.resolveLogPath(undefined, '/d/u.jsonl'), '/d/u.jsonl');
  assert.equal(usage.resolveLogPath('off', '/d/u.jsonl'), null);
  assert.equal(usage.resolveLogPath('0', '/d/u.jsonl'), null);
  assert.equal(usage.resolveLogPath('/tmp/x.jsonl', '/d'), '/tmp/x.jsonl');
});
