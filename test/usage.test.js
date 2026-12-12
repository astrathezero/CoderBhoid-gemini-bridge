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

const WINDOW_USAGE = ({ sent = 0, out = 0, transcript = 0, cacheRead = 0 } = {}) => ({
  input_tokens: 0,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: 0,
  output_tokens: out,
  transcript_tokens: transcript,
  sent_tokens: sent,
  fix_tokens: 0,
  estimated: true
});

test('failed requests are logged with ok:false and count as failed, not requests', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const file = path.join(dir, 'usage.jsonl');
  const rec = new usage.UsageRecorder({ filePath: file });
  const u = usage.computeUsage({ fullText: chars(400), sentText: chars(400), replies: [chars(40)] });
  rec.record({ source: 'openai', platform: 'Gemini', model: 'gemini-web', usage: u });
  const failedUsage = {
    input_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 0,
    transcript_tokens: 0,
    sent_tokens: 42,
    fix_tokens: 0,
    estimated: true
  };
  rec.record({
    source: 'openai',
    platform: 'Gemini',
    model: 'gemini-web',
    thread: 'current',
    ok: false,
    error: 'quota_exceeded',
    fixes: 1,
    usage: failedUsage
  });
  rec.recordFailed({
    source: 'anthropic',
    platform: 'Gemini',
    model: 'neon',
    thread: 'new',
    error: '502',
    fixes: 0,
    usage: { ...failedUsage, sent_tokens: 8 }
  });
  const s = rec.summary();
  assert.equal(s.totals.requests, 1);
  assert.equal(s.totals.failed, 2);
  assert.equal(s.totals.sent_tokens, 150);
  assert.equal(s.totals.output_tokens, 10);
  assert.equal(s.by_platform.Gemini.requests, 1);
  assert.equal(s.by_platform.Gemini.failed, 2);
  assert.equal(s.by_platform.Gemini.sent_tokens, 150);
  assert.equal(s.by_model['gemini-web'].failed, 1);
  assert.equal(s.by_model.neon.requests, 0);
  assert.equal(s.by_model.neon.failed, 1);
  assert.equal(s.by_model.neon.sent_tokens, 8);
  assert.deepEqual(s.quota_windows.Gemini, {
    since: s.quota_windows.Gemini.since,
    requests: 1,
    failed: 2,
    sent_tokens: 150,
    output_tokens: 10,
    last_quota_at: null
  });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal('ok' in lines[0], false, 'successful lines keep having no ok field');
  assert.equal(lines[1].ok, false);
  assert.equal(lines[1].error, 'quota_exceeded');
  assert.equal(lines[1].fixes, 1);
  assert.equal(lines[1].thread, 'current');
  assert.deepEqual(lines[1].usage, failedUsage);
  assert.equal(lines[2].ok, false);
  assert.equal(lines[2].error, '502');
  assert.equal(lines[2].usage.sent_tokens, 8);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('recordQuotaEvent closes the window, and the next window restarts at the first success', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const file = path.join(dir, 'usage.jsonl');
  const rec = new usage.UsageRecorder({ filePath: file });
  const at = (hm) => `2026-01-15T${hm}:00.000Z`;
  rec.record({ at: at('10:00'), platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 100, out: 10, transcript: 1000, cacheRead: 900 }) });
  rec.record({ at: at('10:10'), platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 50, out: 5, transcript: 500 }) });
  rec.record({
    at: at('10:20'),
    platform: 'Gemini Enterprise',
    model: 'm',
    ok: false,
    error: '502',
    fixes: 0,
    usage: WINDOW_USAGE({ sent: 7 })
  });
  const ev = rec.recordQuotaEvent('Gemini Enterprise', at('10:30'));
  assert.deepEqual(ev, {
    at: at('10:30'),
    type: 'quota_exceeded',
    platform: 'Gemini Enterprise',
    window: {
      since: at('10:00'),
      requests: 2,
      failed: 1,
      sent_tokens: 157,
      output_tokens: 15,
      transcript_tokens: 1500,
      cache_read_input_tokens: 900
    }
  });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines[lines.length - 1], ev);
  let w = rec.summary().quota_windows['Gemini Enterprise'];
  assert.equal(w.requests, 0);
  assert.equal(w.failed, 0);
  assert.equal(w.sent_tokens, 0);
  assert.equal(w.last_quota_at, at('10:30'));

  // A quota_exceeded retry right after the event stays out of the next window.
  rec.record({
    at: at('10:40'),
    platform: 'Gemini Enterprise',
    model: 'm',
    ok: false,
    error: 'quota_exceeded',
    fixes: 0,
    usage: WINDOW_USAGE({ sent: 999 })
  });
  w = rec.summary().quota_windows['Gemini Enterprise'];
  assert.equal(w.requests, 0);
  assert.equal(w.failed, 0);
  assert.equal(w.sent_tokens, 0);

  // The first successful request after the event opens the new window.
  rec.record({ at: at('11:00'), platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 5, out: 2, transcript: 50 }) });
  w = rec.summary().quota_windows['Gemini Enterprise'];
  assert.deepEqual(w, {
    since: at('11:00'),
    requests: 1,
    failed: 0,
    sent_tokens: 5,
    output_tokens: 2,
    last_quota_at: at('10:30')
  });
  // Totals still count everything, including the out-of-window retry.
  assert.equal(rec.summary().totals.requests, 3);
  assert.equal(rec.summary().totals.failed, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('quota windows are kept in memory when no log file is set', () => {
  const rec = new usage.UsageRecorder();
  rec.record({ platform: 'Claude', model: 'm', usage: WINDOW_USAGE({ sent: 10, out: 3, transcript: 40 }) });
  const ev = rec.recordQuotaEvent('Claude');
  assert.equal(ev.type, 'quota_exceeded');
  assert.equal(ev.window.requests, 1);
  assert.equal(ev.window.sent_tokens, 10);
  const w = rec.summary().quota_windows.Claude;
  assert.equal(w.requests, 0);
  assert.equal(w.last_quota_at, ev.at);
});

test('quota windows are seeded from an existing log file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const file = path.join(dir, 'usage.jsonl');
  const at = (hm) => `2026-01-15T${hm}:00.000Z`;
  const entries = [
    { at: at('09:00'), source: 'openai', platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 100, out: 10, transcript: 1000, cacheRead: 900 }) },
    { at: at('09:10'), source: 'openai', platform: 'Gemini Enterprise', model: 'm', ok: false, error: '502', fixes: 0, usage: WINDOW_USAGE({ sent: 7 }) },
    { at: at('09:20'), source: 'openai', platform: 'Claude', model: 'm', usage: WINDOW_USAGE({ sent: 3, out: 1, transcript: 30 }) },
    // The stored window snapshot is stale on purpose: seeding recomputes it.
    { at: at('09:30'), type: 'quota_exceeded', platform: 'Gemini Enterprise', window: { since: at('09:00'), requests: 999, failed: 999, sent_tokens: 999, output_tokens: 999, transcript_tokens: 999, cache_read_input_tokens: 999 } },
    { at: at('09:40'), source: 'openai', platform: 'Gemini Enterprise', model: 'm', ok: false, error: 'quota_exceeded', fixes: 0, usage: WINDOW_USAGE({ sent: 999 }) },
    { at: at('10:00'), source: 'openai', platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 50, out: 5, transcript: 500, cacheRead: 400 }) },
    { at: at('10:10'), source: 'openai', platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 50, out: 5, transcript: 500, cacheRead: 400 }) }
  ];
  fs.writeFileSync(file, `${entries.map((e) => JSON.stringify(e)).join('\n')}\nnot json\n`);

  const rec = new usage.UsageRecorder({ filePath: file });
  assert.deepEqual(rec.summary().quota_windows['Gemini Enterprise'], {
    since: at('10:00'),
    requests: 2,
    failed: 0,
    sent_tokens: 100,
    output_tokens: 10,
    last_quota_at: at('09:30')
  });
  assert.deepEqual(rec.summary().quota_windows.Claude, {
    since: at('09:20'),
    requests: 1,
    failed: 0,
    sent_tokens: 3,
    output_tokens: 1,
    last_quota_at: null
  });

  // Seeded windows keep accumulating in memory after construction.
  rec.record({ at: at('10:20'), platform: 'Gemini Enterprise', model: 'm', usage: WINDOW_USAGE({ sent: 1, out: 1, transcript: 10 }) });
  const ev = rec.recordQuotaEvent('Gemini Enterprise', at('10:30'));
  assert.deepEqual(ev.window, {
    since: at('10:00'),
    requests: 3,
    failed: 0,
    sent_tokens: 101,
    output_tokens: 11,
    transcript_tokens: 1010,
    cache_read_input_tokens: 800
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('BRIDGE_USAGE_LOG resolution', () => {
  assert.equal(usage.resolveLogPath(undefined, '/d/u.jsonl'), '/d/u.jsonl');
  assert.equal(usage.resolveLogPath('off', '/d/u.jsonl'), null);
  assert.equal(usage.resolveLogPath('0', '/d/u.jsonl'), null);
  assert.equal(usage.resolveLogPath('/tmp/x.jsonl', '/d'), '/tmp/x.jsonl');
});
