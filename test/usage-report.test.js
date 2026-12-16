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
  formatTextReport,
  parseArgs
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
    fixes = 0,
    model = 'test-model',
    source = 'openai',
    served_model,
    thread,
    breakdown,
    account
  } = opts;
  return {
    at: atIso,
    source,
    platform,
    model,
    ...(served_model !== undefined ? { served_model } : {}),
    ...(thread !== undefined ? { thread } : {}),
    ...(breakdown !== undefined ? { breakdown } : {}),
    ...(account !== undefined ? { account } : {}),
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

function quota(atIso, platform = 'Gemini Enterprise', account) {
  return { at: atIso, type: 'quota_exceeded', platform, ...(account ? { account } : {}) };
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
    'composition',
    'corrupt',
    'filters',
    'generatedAt',
    'quotaEstimates',
    'skipped',
    'totals',
    'windows'
  ]);
  assert.deepEqual(report.composition, { skipped: 2, rows: [], totals: [] });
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
      'composition',
      'corrupt',
      'filters',
      'generatedAt',
      'quotaEstimates',
      'skipped',
      'totals',
      'windows'
    ]);
    assert.deepEqual(missingJson.composition, { skipped: 0, rows: [], totals: [] });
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

/* ---------------- C. prompt composition ---------------- */

const bk = ({ system = 0, tools = 0, tool_results = 0, conversation = 0, framing = 0 } = {}) => ({
  system_tokens: system,
  tools_tokens: tools,
  tool_results_tokens: tool_results,
  conversation_tokens: conversation,
  framing_tokens: framing
});

test('composition groups by platform+model, splits full/delta, totals per kind, skips lines without breakdown', () => {
  const entries = [
    req(at(0), {
      platform: 'Gemini Enterprise',
      model: 'gemini-enterprise',
      served_model: 'Gemini Enterprise (Auto)',
      thread: 'new',
      sent: 1000,
      breakdown: bk({ system: 700, tools: 200, tool_results: 50, conversation: 50 })
    }),
    req(at(1), {
      platform: 'Gemini Enterprise',
      model: 'gemini-enterprise',
      served_model: 'Gemini Enterprise (Auto)',
      thread: 'current',
      sent: 1000,
      breakdown: bk({ system: 500, tools: 300, tool_results: 100, conversation: 100 })
    }),
    req(at(2), {
      platform: 'Gemini Enterprise',
      model: 'gemini-enterprise',
      served_model: 'Gemini Enterprise (Auto)',
      thread: 'continue',
      sent: 200,
      breakdown: bk({ system: 100, tools: 0, tool_results: 50, conversation: 50 })
    }),
    // served_model equal to the requested model is not shown.
    req(at(3), {
      platform: 'Claude',
      model: 'claude-x',
      served_model: 'claude-x',
      thread: 'new',
      sent: 400,
      breakdown: bk({ system: 100, tools: 0, tool_results: 0, conversation: 300 })
    }),
    // Older line without breakdown: ignored here, counted as skipped.
    req(at(4), { platform: 'Claude', model: 'claude-x', thread: 'new', sent: 999 }),
    // Quota events are not request lines and do not count as skipped here.
    quota(at(5), 'Claude')
  ];

  const report = reportFor(entries);
  assert.equal(report.composition.skipped, 1);
  assert.equal(report.composition.rows.length, 3);

  const [geFull, geDelta, claudeFull] = report.composition.rows;
  assert.deepEqual(
    {
      platform: geFull.platform,
      model: geFull.model,
      served_model: geFull.served_model,
      source: geFull.source,
      kind: geFull.kind,
      requests: geFull.requests,
      avg_sent_tokens: geFull.avg_sent_tokens,
      avg_system_tokens: geFull.avg_system_tokens,
      avg_tools_tokens: geFull.avg_tools_tokens,
      avg_tool_results_tokens: geFull.avg_tool_results_tokens,
      avg_conversation_tokens: geFull.avg_conversation_tokens,
      system_share_pct: geFull.system_share_pct,
      tools_share_pct: geFull.tools_share_pct
    },
    {
      platform: 'Gemini Enterprise',
      model: 'gemini-enterprise',
      served_model: 'Gemini Enterprise (Auto)',
      source: null,
      kind: 'full',
      requests: 2,
      avg_sent_tokens: 1000,
      avg_system_tokens: 600,
      avg_tools_tokens: 250,
      avg_tool_results_tokens: 75,
      avg_conversation_tokens: 75,
      system_share_pct: 60,
      tools_share_pct: 25
    }
  );
  assert.equal(geDelta.kind, 'delta');
  assert.equal(geDelta.requests, 1);
  assert.equal(geDelta.served_model, 'Gemini Enterprise (Auto)');
  assert.equal(geDelta.avg_sent_tokens, 200);
  assert.equal(geDelta.system_share_pct, 50);
  assert.equal(geDelta.tools_share_pct, 0);
  assert.equal(claudeFull.platform, 'Claude');
  assert.equal(claudeFull.served_model, null, 'served == model -> omitted');

  // Total row per kind aggregates across groups.
  assert.equal(report.composition.totals.length, 2);
  const [fullTotal, deltaTotal] = report.composition.totals;
  assert.equal(fullTotal.kind, 'full');
  assert.equal(fullTotal.platform, 'Total');
  assert.equal(fullTotal.requests, 3);
  assert.equal(fullTotal.avg_sent_tokens, 800); // (1000+1000+400)/3
  assert.equal(fullTotal.avg_system_tokens, Math.round(1300 / 3));
  assert.equal(fullTotal.avg_tools_tokens, Math.round(500 / 3));
  assert.equal(fullTotal.system_share_pct, Math.round((1300 / 2400) * 100));
  assert.equal(fullTotal.tools_share_pct, Math.round((500 / 2400) * 100));
  assert.equal(deltaTotal.kind, 'delta');
  assert.equal(deltaTotal.requests, 1);
  assert.equal(deltaTotal.avg_sent_tokens, 200);

  const text = formatTextReport(report, { file: 'usage.jsonl' });
  assert.match(text, /C\. Prompt composition by provider and model/);
  assert.match(text, /gemini-enterprise \(Gemini Enterprise \(Auto\)\)/);
  assert.match(text, /Avg sent tokens/);
  assert.match(text, /System share \(%\)/);
  assert.match(text, /Skipped 1 request line\(s\) without a prompt breakdown/);
  // Total rows are present (one per kind).
  assert.ok(text.includes('Total'), text);
});

test('composition omits served_model when it is inconsistent within a group', () => {
  const entries = [
    req(at(0), { model: 'm1', served_model: 'served-a', thread: 'new', sent: 100, breakdown: bk({ system: 10 }) }),
    req(at(1), { model: 'm1', served_model: 'served-b', thread: 'continue', sent: 100, breakdown: bk({ system: 20 }) })
  ];
  const report = reportFor(entries);
  assert.equal(report.composition.rows.length, 2, 'full and delta rows still split');
  assert.equal(report.composition.rows[0].served_model, null);
  assert.equal(report.composition.rows[1].served_model, null);
});

test('composition respects --days and --platform filters', () => {
  const now = new Date(2026, 0, 16, 12, 0, 0);
  const mk = (d, h) => new Date(2026, 0, d, h, 0, 0).toISOString();
  const entries = [
    req(mk(13, 10), { platform: 'Gemini Enterprise', model: 'ge', thread: 'new', sent: 100, breakdown: bk({ system: 90 }) }),
    req(mk(16, 9), { platform: 'Gemini Enterprise', model: 'ge', thread: 'new', sent: 200, breakdown: bk({ system: 100 }) }),
    req(mk(16, 10), { platform: 'Claude', model: 'cx', thread: 'new', sent: 400, breakdown: bk({ system: 200 }) }),
    req(mk(16, 11), { platform: 'Claude', model: 'cx', thread: 'new', sent: 10 })
  ];

  const last1 = buildReport(entries, { now, days: 1 });
  assert.deepEqual(
    last1.composition.rows.map((r) => r.platform),
    ['Gemini Enterprise', 'Claude'],
    'the Jan 13 line is outside the last-day window'
  );
  assert.equal(last1.composition.skipped, 1, 'only in-window lines without breakdown count');

  const claudeOnly = buildReport(entries, { now, platform: 'claude' });
  assert.equal(claudeOnly.composition.rows.length, 1);
  assert.equal(claudeOnly.composition.rows[0].platform, 'Claude');
  assert.equal(claudeOnly.composition.skipped, 1);
});

test('--by-source adds source to the composition grouping (report, args, and CLI --json)', () => {
  const entries = [
    req(at(0), { source: 'openai', model: 'm1', thread: 'new', sent: 1000, breakdown: bk({ system: 700 }) }),
    req(at(1), { source: 'anthropic', model: 'm1', thread: 'new', sent: 500, breakdown: bk({ system: 100 }) }),
    req(at(2), { source: 'openai', model: 'm1', thread: 'continue', sent: 100, breakdown: bk({ system: 10 }) })
  ];

  const grouped = reportFor(entries);
  assert.equal(grouped.composition.rows.length, 2, 'without --by-source, openai+anthropic merge into full+delta');
  assert.equal(grouped.composition.rows[0].source, null);

  const bySource = reportFor(entries, { bySource: true });
  assert.equal(bySource.filters.bySource, true);
  assert.equal(bySource.composition.rows.length, 3);
  assert.deepEqual(
    bySource.composition.rows.map((r) => [r.source, r.kind, r.requests]),
    [
      ['openai', 'full', 1],
      ['openai', 'delta', 1],
      ['anthropic', 'full', 1]
    ]
  );
  const anthropicRow = bySource.composition.rows.find((r) => r.source === 'anthropic');
  assert.equal(anthropicRow.avg_sent_tokens, 500);
  assert.equal(anthropicRow.system_share_pct, 20);

  const text = formatTextReport(bySource, { file: 'usage.jsonl' });
  assert.match(text, /Source/);
  assert.match(text, /anthropic/);

  assert.equal(parseArgs(['--by-source']).bySource, true);
  assert.equal(parseArgs([]).bySource, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-report-'));
  try {
    const file = path.join(dir, 'usage.jsonl');
    fs.writeFileSync(file, textOf(entries));
    const script = path.join(__dirname, '..', 'scripts', 'usage-report.js');
    const run = spawnSync(process.execPath, [script, '--file', file, '--json', '--by-source'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const json = JSON.parse(run.stdout);
    assert.equal(json.filters.bySource, true);
    assert.equal(json.composition.rows.length, 3);
    assert.ok(json.composition.rows.some((r) => r.source === 'anthropic'));

    const textRun = spawnSync(process.execPath, [script, '--file', file, '--by-source'], { encoding: 'utf8' });
    assert.equal(textRun.status, 0, textRun.stderr);
    assert.match(textRun.stdout, /C\. Prompt composition by provider and model/);
    assert.match(textRun.stdout, /anthropic/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- account grouping ---------------- */

test('account filter is a case-insensitive substring', () => {
  const entries = [
    req(at(0), { platform: 'AI Pass', account: 'alpha***@example.com', sent: 100 }),
    req(at(1), { platform: 'AI Pass', account: 'beta***@example.com', sent: 200 }),
    req(at(2), { platform: 'Gemini Enterprise', account: 'alpha***@corp.com', sent: 300 }),
    req(at(3), { platform: 'Claude', sent: 400 })
  ];

  const alpha = reportFor(entries, { account: 'ALPHA' });
  assert.equal(alpha.filters.account, 'ALPHA');
  assert.equal(alpha.totals.ok, 2);
  assert.equal(alpha.totals.sent_tokens, 400);
  assert.deepEqual([...new Set(alpha.windows.map((w) => w.platform))].sort(), ['AI Pass', 'Gemini Enterprise']);

  const none = reportFor(entries, { account: 'nomatch' });
  assert.equal(none.totals.ok, 0);
  assert.deepEqual(none.windows, []);

  assert.equal(parseArgs(['--account', 'x']).account, 'x');
  assert.equal(parseArgs(['--account=y']).account, 'y');
});

test('--by-account groups usage and days per platform and account', () => {
  const entries = [
    req(at(0), { platform: 'AI Pass', account: 'ab***@example.com', sent: 100, out: 10, fixes: 1 }),
    req(at(10), { platform: 'AI Pass', account: 'ab***@example.com', sent: 50, out: 5 }),
    req(at(20), { platform: 'AI Pass', account: 'cd***@example.com', sent: 300 }),
    req(at(30), { platform: 'Gemini Enterprise', sent: 400 }),
    quota(at(40), 'AI Pass', 'ab***@example.com')
  ];

  const report = reportFor(entries, { byAccount: true });
  assert.equal(report.filters.byAccount, true);
  assert.equal(report.byAccount.length, 3);

  const ab = report.byAccount.find((r) => r.platform === 'AI Pass' && r.account === 'ab***@example.com');
  assert.deepEqual(ab, {
    platform: 'AI Pass',
    account: 'ab***@example.com',
    days: 1,
    ok: 2,
    failed: 0,
    avg_ok_per_day: 2,
    avg_sent_tokens_per_day: 150,
    sent_tokens: 150,
    output_tokens: 15,
    transcript_tokens: 0,
    cache_read_input_tokens: 0,
    fixes: 1,
    quota_events: 1
  });
  const unknown = report.byAccount.find((r) => r.platform === 'Gemini Enterprise');
  assert.equal(unknown.account, 'unknown');
  assert.equal(unknown.sent_tokens, 400);

  // One local date -> one row per platform+account.
  assert.equal(report.byAccountDay.length, 3);
  const abDay = report.byAccountDay.find((d) => d.platform === 'AI Pass' && d.account === 'ab***@example.com');
  assert.equal(abDay.ok, 2);
  assert.equal(abDay.sent_tokens, 150);
  assert.equal(abDay.quota_events, 1);

  const text = formatTextReport(report, { file: 'usage.jsonl' });
  assert.match(text, /By platform & account \(summary\)/);
  assert.match(text, /Avg sent tokens\/day/);
  assert.match(text, /By platform & account \(per day\)/);
  assert.match(text, /ab\*\*\*@example\.com/);

  assert.equal(parseArgs(['--by-account']).byAccount, true);
  assert.equal(parseArgs(['--byAccount']).byAccount, true);
  assert.equal(parseArgs([]).byAccount, false);
});

test('account grouping is auto-enabled when entries carry an account', () => {
  const entries = [req(at(0), { platform: 'AI Pass', account: 'ab***@example.com', sent: 10, out: 2 })];
  const report = reportFor(entries);
  assert.equal(report.filters.byAccount, true);
  assert.equal(report.byAccount.length, 1);
  assert.equal(report.byAccount[0].account, 'ab***@example.com');
  assert.equal(report.byAccount[0].days, 1);
  assert.equal(report.byAccountDay.length, 1);

  // No account anywhere and no flag: the default JSON keys stay unchanged.
  const plain = reportFor([req(at(0), { sent: 10 })]);
  assert.equal(plain.filters.byAccount, false);
  assert.equal('byAccount' in plain, false);
  assert.equal('byAccountDay' in plain, false);
});

test('quota windows and estimates split by platform+account', () => {
  const entries = [
    req(at(0), { platform: 'AI Pass', account: 'ab***@example.com', sent: 100 }),
    req(at(1), { platform: 'AI Pass', account: 'cd***@example.com', sent: 200 }),
    quota(at(2), 'AI Pass', 'ab***@example.com'),
    req(at(3), { platform: 'AI Pass', account: 'ab***@example.com', sent: 300 }),
    quota(at(4), 'AI Pass', 'ab***@example.com'),
    req(at(5), { platform: 'AI Pass', account: 'cd***@example.com', sent: 400 })
  ];
  const report = reportFor(entries);
  assert.equal(report.windows.length, 3);

  const abClosed = report.windows.filter((w) => w.account === 'ab***@example.com' && w.ended_in_quota);
  assert.equal(abClosed.length, 2);
  assert.equal(abClosed[0].sent_tokens, 100);
  assert.equal(abClosed[1].sent_tokens, 300);

  // The ab quota events do not close the cd window.
  const cdOpen = report.windows.find((w) => w.account === 'cd***@example.com' && w.open);
  assert.equal(cdOpen.sent_tokens, 600);
  assert.equal(cdOpen.requests, 2);

  assert.equal(report.quotaEstimates.length, 1);
  assert.equal(report.quotaEstimates[0].account, 'ab***@example.com');
  assert.equal(report.quotaEstimates[0].closed_windows, 2);
  assert.equal(report.quotaEstimates[0].avg_sent_tokens, 200);

  const text = formatTextReport(report, { file: 'usage.jsonl' });
  assert.match(text, /By quota window \(per platform\)/);
  const quotaSection = text.slice(text.indexOf('By quota window (per platform)'));
  const header = quotaSection.split('\n').find((l) => l.startsWith('Platform') && l.includes('Account'));
  assert.ok(header, text);
  assert.match(text, /ab\*\*\*@example\.com/);
});
