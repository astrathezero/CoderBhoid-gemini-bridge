'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  parseLines,
  buildReport,
  formatTextReport
} = require('../scripts/usage-report');

// Fixed local base time (2026-01-15 10:00 local). Offsets are in minutes.
// Expected local dates below are always computed from Date local getters,
// never hardcoded from the UTC date, so the tests hold in any time zone.
const BASE = new Date(2026, 0, 15, 10, 0, 0);
const at = (minutes) => new Date(BASE.getTime() + minutes * 60000).toISOString();
const atDate = (minutes) => new Date(BASE.getTime() + minutes * 60000);

function localDateKey(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function req(atIso, opts = {}) {
  const {
    platform = 'Gemini Enterprise',
    ok,
    error,
    sent = 0,
    out = 0,
    transcript = 0,
    cacheRead = 0,
    fixes = 0
  } = opts;
  return {
    at: atIso,
    source: 'openai',
    platform,
    model: 'test-model',
    fixes,
    ...(ok !== undefined ? { ok } : {}),
    ...(error !== undefined ? { error } : {}),
    usage: {
      input_tokens: 0,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: 0,
      output_tokens: out,
      transcript_tokens: transcript,
      sent_tokens: sent,
      fix_tokens: 0,
      estimated: true
    }
  };
}

function quota(atIso, platform = 'Gemini Enterprise') {
  return { at: atIso, type: 'quota_exceeded', platform };
}

const textOf = (entries) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const reportFor = (entries, opts = {}) =>
  buildReport(parseLines(textOf(entries)), { now: atDate(600), ...opts });

test('day grouping across local midnight', () => {
  const before = new Date(2026, 0, 15, 23, 59, 0);
  const after = new Date(2026, 0, 16, 0, 1, 0);
  const entries = [
    req(before.toISOString(), { sent: 100, out: 10, transcript: 1000, cacheRead: 900, fixes: 2 }),
    req(after.toISOString(), { sent: 200, out: 20, transcript: 2000, cacheRead: 1800, fixes: 1 })
  ];
  const parsed = parseLines(textOf(entries));
  assert.equal(parsed.skipped, 0);
  const report = buildReport(parsed, { now: new Date(2026, 0, 16, 12) });

  const expectedDates = [localDateKey(before.toISOString()), localDateKey(after.toISOString())];
  assert.notEqual(expectedDates[0], expectedDates[1]);
  assert.deepEqual(report.byDay.map((d) => d.date), expectedDates);
  assert.deepEqual(
    (({ ok, failed, sent_tokens, output_tokens, transcript_tokens, cache_read_input_tokens, fixes, quota_events }) => ({
      ok,
      failed,
      sent_tokens,
      output_tokens,
      transcript_tokens,
      cache_read_input_tokens,
      fixes,
      quota_events
    }))(report.byDay[0]),
    { ok: 1, failed: 0, sent_tokens: 100, output_tokens: 10, transcript_tokens: 1000, cache_read_input_tokens: 900, fixes: 2, quota_events: 0 }
  );
  assert.equal(report.byDay[1].sent_tokens, 200);
  assert.equal(report.totals.ok, 2);
  assert.equal(report.totals.sent_tokens, 300);
  assert.equal(report.totals.transcript_tokens, 3000);
  assert.equal(report.totals.cache_read_input_tokens, 2700);
  assert.equal(report.totals.fixes, 3);
});

test('failed lines counted, lines without ok are successful', () => {
  const entries = [
    req(at(0), { sent: 10, out: 5 }),
    req(at(10), { ok: false, error: 'tab_busy', sent: 5 }),
    req(at(20), { ok: false, error: '502', sent: 7 }),
    // Failed usage may carry only sent_tokens.
    { at: at(30), platform: 'Gemini Enterprise', ok: false, error: 'quota_exceeded', usage: { sent_tokens: 42 } }
  ];
  const report = reportFor(entries);
  assert.equal(report.byDay.length, 1);
  assert.equal(report.byDay[0].ok, 1);
  assert.equal(report.byDay[0].failed, 3);
  assert.equal(report.byDay[0].sent_tokens, 64);
  assert.equal(report.byDay[0].output_tokens, 5);
  assert.equal(report.totals.failed, 3);
  assert.equal(report.windows[0].requests, 4);
});

test('corrupt and blank lines skipped and counted', () => {
  const good1 = req(at(0), { sent: 1 });
  const good2 = req(at(10), { sent: 2 });
  const text =
    [
      JSON.stringify(good1),
      '',
      'not json',
      '{"at":',
      '[1,2]',
      '{"at":"not-a-date","platform":"Gemini Enterprise"}',
      JSON.stringify(good2)
    ].join('\n') + '\n';

  const parsed = parseLines(text);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.corrupt, 4);
  // 4 corrupt + 1 interior blank; the trailing newline is not counted.
  assert.equal(parsed.skipped, 5);

  const report = buildReport(parsed, { now: atDate(600) });
  assert.equal(report.skipped, 5);
  assert.equal(report.corrupt, 4);
  assert.equal(report.totals.ok, 2);
  assert.equal(report.totals.sent_tokens, 3);
});

test('window splits on a quota event', () => {
  const entries = [
    req(at(0), { sent: 100 }),
    req(at(10), { sent: 100 }),
    quota(at(20)),
    req(at(30), { sent: 50 }),
    req(at(40), { sent: 50 })
  ];
  const report = reportFor(entries);
  assert.equal(report.byDay[0].quota_events, 1);
  assert.equal(report.windows.length, 2);

  const [closed, open] = report.windows;
  assert.equal(closed.platform, 'Gemini Enterprise');
  assert.equal(closed.start, at(0));
  assert.equal(closed.end, at(20));
  assert.equal(closed.open, false);
  assert.equal(closed.ended_in_quota, true);
  assert.equal(closed.duration_ms, 20 * 60000);
  assert.equal(closed.ok, 2);
  assert.equal(closed.failed, 0);
  assert.equal(closed.requests, 2);
  assert.equal(closed.sent_tokens, 200);

  assert.equal(open.start, at(30));
  assert.equal(open.end, null);
  assert.equal(open.open, true);
  assert.equal(open.ended_in_quota, false);
  assert.equal(open.ok, 2);
  assert.equal(open.sent_tokens, 100);
});

test('quota_exceeded retries after the event stay in the closed window', () => {
  const entries = [
    req(at(0), { sent: 10 }),
    req(at(10), { sent: 10 }),
    quota(at(20)),
    req(at(25), { ok: false, error: 'quota_exceeded', sent: 999 }),
    req(at(26), { ok: false, error: 'quota_exceeded', sent: 999 }),
    req(at(30), { sent: 10 }),
    req(at(40), { sent: 10 })
  ];
  const report = reportFor(entries);
  assert.equal(report.windows.length, 2);
  assert.equal(report.windows[0].ended_in_quota, true);
  assert.equal(report.windows[0].ok, 2);
  assert.equal(report.windows[0].failed, 2);
  assert.equal(report.windows[0].sent_tokens, 10 + 10 + 999 + 999);
  // New window starts at the first successful request, not at a retry.
  assert.equal(report.windows[1].start, at(30));
  assert.equal(report.windows[1].ok, 2);
  assert.equal(report.windows[1].failed, 0);

  // If the file ends with retries, there is no spurious open window.
  const tailOnly = reportFor([
    req(at(0), { sent: 10 }),
    quota(at(10)),
    req(at(15), { ok: false, error: 'quota_exceeded', sent: 5 })
  ]);
  assert.equal(tailOnly.windows.length, 1);
  assert.equal(tailOnly.windows[0].failed, 1);
  assert.equal(tailOnly.windows[0].open, false);
});

test('last window is open and ends now', () => {
  const entries = [
    req(at(0), { sent: 10 }),
    req(at(10), { sent: 10 }),
    req(at(20), { ok: false, error: 'tab_busy', sent: 3 })
  ];
  const report = buildReport(parseLines(textOf(entries)), { now: atDate(90) });
  assert.equal(report.windows.length, 1);
  const w = report.windows[0];
  assert.equal(w.open, true);
  assert.equal(w.end, null);
  assert.equal(w.ended_in_quota, false);
  assert.equal(w.duration_ms, 90 * 60000);
  assert.equal(w.ok, 2);
  assert.equal(w.failed, 1);
  assert.equal(w.requests, 3);
});

test('platform filter is a case-insensitive substring', () => {
  const entries = [
    req(at(0), { platform: 'Gemini Enterprise', sent: 100 }),
    req(at(1), { platform: 'Gemini', sent: 200 }),
    req(at(2), { platform: 'Claude', sent: 300 }),
    quota(at(3), 'Gemini Enterprise'),
    quota(at(4), 'Claude'),
    req(at(5), { platform: 'Gemini Enterprise', sent: 400 })
  ];

  const enterprise = reportFor(entries, { platform: 'enterprise' });
  assert.deepEqual([...new Set(enterprise.windows.map((w) => w.platform))], ['Gemini Enterprise']);
  assert.equal(enterprise.totals.ok, 2);
  assert.equal(enterprise.totals.quota_events, 1);
  assert.equal(enterprise.windows.length, 2);
  assert.equal(enterprise.windows[0].sent_tokens, 100);
  assert.equal(enterprise.windows[1].sent_tokens, 400);

  const gemini = reportFor(entries, { platform: 'GEMINI' });
  assert.deepEqual([...new Set(gemini.windows.map((w) => w.platform))].sort(), ['Gemini', 'Gemini Enterprise']);
  assert.equal(gemini.totals.ok, 3);
  assert.equal(gemini.totals.quota_events, 1);
});

test('--days keeps only the last N local days', () => {
  const now = new Date(2026, 0, 16, 12, 0, 0);
  const mk = (d, h) => new Date(2026, 0, d, h, 0, 0).toISOString();
  const entries = [
    req(mk(13, 10), { sent: 1 }),
    req(mk(14, 10), { sent: 2 }),
    req(mk(15, 23), { sent: 4 }),
    req(mk(16, 9), { sent: 8 })
  ];
  const last2 = buildReport(entries, { now, days: 2 });
  assert.deepEqual(last2.byDay.map((d) => d.date), [localDateKey(mk(15, 23)), localDateKey(mk(16, 9))]);
  assert.equal(last2.totals.ok, 2);
  assert.equal(last2.totals.sent_tokens, 12);

  const last1 = buildReport(entries, { now, days: 1 });
  assert.equal(last1.totals.ok, 1);
  assert.equal(last1.totals.sent_tokens, 8);
});

test('closed-window lines, quota estimate, and estimate disclaimer in text', () => {
  const entries = [
    req(at(0), { sent: 600 }),
    req(at(1), { sent: 600 }),
    quota(at(2)),
    req(at(10), { sent: 1500 }),
    req(at(11), { sent: 1500 }),
    req(at(12), { sent: 1500 }),
    quota(at(13)),
    req(at(20), { sent: 50 })
  ];
  const report = reportFor(entries);
  assert.equal(report.quotaEstimates.length, 1);
  assert.deepEqual(report.quotaEstimates[0], {
    platform: 'Gemini Enterprise',
    closed_windows: 2,
    avg_requests: 3,
    min_requests: 2,
    avg_sent_tokens: 2850,
    min_sent_tokens: 1200
  });

  const text = formatTextReport(report, { file: 'usage.jsonl' });
  assert.match(text, /By day \(local date\)/);
  assert.match(text, /By quota window \(per platform\)/);
  assert.match(text, /Gemini Enterprise hit its quota after 2 requests \(~1,200 tokens sent\) in 2m/);
  assert.match(text, /Gemini Enterprise hit its quota after 3 requests \(~4,500 tokens sent\) in 3m/);
  assert.match(text, /average 3 requests and ~2,850 sent tokens per window; minimum 2 requests and ~1,200 sent tokens/);
  assert.match(text, /Token numbers are estimates from character counts/);
  assert.ok(text.trimEnd().endsWith('Skipped 0 blank/corrupt line(s).'), text);
});

test('--json shape is stable (pure report and CLI)', () => {
  const entries = [req(at(0), { sent: 10, out: 3 }), quota(at(10)), req(at(20), { sent: 5 })];
  const report = reportFor(entries);
  assert.deepEqual(Object.keys(report).sort(), [
    'byDay',
    'corrupt',
    'filters',
    'generatedAt',
    'quotaEstimates',
    'skipped',
    'totals',
    'windows'
  ]);
  assert.deepEqual(Object.keys(report.byDay[0]).sort(), [
    'cache_read_input_tokens',
    'date',
    'failed',
    'fixes',
    'ok',
    'output_tokens',
    'quota_events',
    'sent_tokens',
    'transcript_tokens'
  ]);
  assert.deepEqual(Object.keys(report.windows[1]).sort(), [
    'duration_ms',
    'end',
    'ended_in_quota',
    'failed',
    'ok',
    'open',
    'output_tokens',
    'platform',
    'requests',
    'sent_tokens',
    'start'
  ]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-report-'));
  try {
    const file = path.join(dir, 'usage.jsonl');
    fs.writeFileSync(file, textOf(entries));
    const script = path.join(__dirname, '..', 'scripts', 'usage-report.js');

    const jsonRun = spawnSync(process.execPath, [script, '--file', file, '--json'], { encoding: 'utf8' });
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const json = JSON.parse(jsonRun.stdout);
    assert.deepEqual(Object.keys(json).sort(), Object.keys(report).sort());
    assert.equal(json.totals.ok, 2);
    assert.equal(json.totals.quota_events, 1);
    assert.equal(json.windows.length, 2);
    assert.equal(json.windows[0].ended_in_quota, true);
    assert.equal(json.windows[1].open, true);

    const textRun = spawnSync(process.execPath, [script, '--file', file], { encoding: 'utf8' });
    assert.equal(textRun.status, 0, textRun.stderr);
    assert.match(textRun.stdout, /By day \(local date\)/);
    assert.match(textRun.stdout, /hit its quota after 1 requests/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing or empty file prints one line and exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-report-'));
  const script = path.join(__dirname, '..', 'scripts', 'usage-report.js');
  try {
    const missing = path.join(dir, 'missing.jsonl');
    const missingRun = spawnSync(process.execPath, [script, '--file', missing], { encoding: 'utf8' });
    assert.equal(missingRun.status, 0, missingRun.stderr);
    assert.equal(missingRun.stdout.trim().split('\n').length, 1);
    assert.match(missingRun.stdout, /No usage data found at/);

    const missingJsonRun = spawnSync(process.execPath, [script, '--file', missing, '--json'], { encoding: 'utf8' });
    assert.equal(missingJsonRun.status, 0, missingJsonRun.stderr);
    assert.equal(missingJsonRun.stdout.trim().split('\n').length, 1);
    const missingJson = JSON.parse(missingJsonRun.stdout);
    assert.deepEqual(Object.keys(missingJson).sort(), [
      'byDay',
      'corrupt',
      'filters',
      'generatedAt',
      'quotaEstimates',
      'skipped',
      'totals',
      'windows'
    ]);
    assert.deepEqual(missingJson.windows, []);

    const empty = path.join(dir, 'empty.jsonl');
    fs.writeFileSync(empty, '');
    const emptyRun = spawnSync(process.execPath, [script, '--file', empty], { encoding: 'utf8' });
    assert.equal(emptyRun.status, 0, emptyRun.stderr);
    assert.equal(emptyRun.stdout.trim().split('\n').length, 1);
    assert.match(emptyRun.stdout, /No usage data in/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
