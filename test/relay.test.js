'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const {
  DEFAULT_CODER_FREE_FALLBACKS,
  parseArgs,
  stripMarkers,
  extractPlan,
  extractPlanBlock,
  parseVerdict,
  assistantTextsAfterLastUser,
  hasEnterpriseTab,
  isGeminiBridgeProvider,
  isDeepSeekPeakTime,
  coderChainForTime,
  parseMonthlyQuota,
  daysUntil,
  isLowMonthlyQuota,
  coderChainFor,
  freeModelsFromList,
  orderFreeFallbacks,
  buildCoderAttempts,
  isFreeUsageLimitError,
  freePool,
  bridgeStatusUrl,
  formatTimestamp,
  makeTitle,
  shortModel,
  capHead,
  capTail,
  parseJsonOutput,
  plannerPrompt,
  coderPrompt,
  coderFixPrompt,
  reviewPrompt
} = require('../lib/relay');

const RELAY_SCRIPT = path.join(__dirname, '..', 'scripts', 'relay.js');
const OFF_PEAK_NOW = new Date('2026-12-21T00:30:00Z');
const PEAK_NOW = new Date('2026-12-21T02:00:00Z');
const QUOTA_RESET_20D_AFTER_DEFAULT_NOW = '2027-01-10T00:30:00Z';

function monthlyQuotaFixture(remainingPct, resetsAt = QUOTA_RESET_20D_AFTER_DEFAULT_NOW) {
  return [
    { sourceId: 'claude', report: { windows: [] } },
    {
      sourceId: 'opencode-go',
      report: {
        windows: [
          { id: 'rolling', remainingPct: 90.28, resetsAt: '2026-12-21T10:38:12.000Z' },
          { id: 'weekly', remainingPct: 53.56, resetsAt: '2026-12-21T00:00:00.000Z' },
          { id: 'monthly', remainingPct, resetsAt }
        ]
      }
    }
  ];
}

// --- unit: coder selection by Bangkok time ----------------------------------

test('isDeepSeekPeakTime: Bangkok peak windows and boundaries from UTC instants', () => {
  const cases = [
    ['2026-12-21T00:30:00Z', false, 'Monday 07:30 Bangkok off-peak'],
    ['2026-12-21T01:00:00Z', true, 'Monday 08:00 Bangkok peak start inclusive'],
    ['2026-12-21T03:59:00Z', true, 'Monday 10:59 Bangkok still peak'],
    ['2026-12-21T04:00:00Z', false, 'Monday 11:00 Bangkok peak end exclusive'],
    ['2026-12-21T05:30:00Z', false, 'Monday 12:30 Bangkok off-peak'],
    ['2026-12-21T06:00:00Z', true, 'Monday 13:00 Bangkok peak start inclusive'],
    ['2026-12-21T09:59:00Z', true, 'Monday 16:59 Bangkok still peak'],
    ['2026-12-21T10:00:00Z', false, 'Monday 17:00 Bangkok peak end exclusive'],
    ['2026-12-19T02:00:00Z', false, 'Saturday 09:00 Bangkok off-peak'],
    ['2026-12-20T02:00:00Z', false, 'Sunday 09:00 Bangkok off-peak']
  ];
  for (const [iso, expected, label] of cases) {
    assert.equal(isDeepSeekPeakTime(new Date(iso)), expected, `${label} (${iso})`);
  }
});

test('coderChainForTime: off-peak DeepSeek -> SubQ -> Ember, peak SubQ -> Ember -> DeepSeek', () => {
  assert.deepEqual(coderChainForTime(OFF_PEAK_NOW), {
    coder: 'opencode/opencode-go/deepseek-v4.1-flash',
    fallbacks: [
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1'
    ]
  });
  assert.deepEqual(coderChainForTime(PEAK_NOW), {
    coder: 'opencode/opencode-go/subq-savant-1.4-free',
    fallbacks: [
      'opencode/opencode-go/muse-ember-1.1',
      'opencode/opencode-go/deepseek-v4.1-flash'
    ]
  });
});

test('parseMonthlyQuota: reads opencode-go monthly remainingPct and resetsAt from array or JSON text', () => {
  const fixture = monthlyQuotaFixture(72, '2027-01-08T08:53:33.000Z');
  const expected = { remainingPct: 72, resetsAt: '2027-01-08T08:53:33.000Z' };
  assert.deepEqual(parseMonthlyQuota(fixture), expected);
  assert.deepEqual(parseMonthlyQuota(JSON.stringify(fixture)), expected);
  assert.equal(parseMonthlyQuota('{not json'), null);
  assert.equal(parseMonthlyQuota([{ sourceId: 'claude', report: { windows: [] } }]), null);
  assert.equal(parseMonthlyQuota([{
    sourceId: 'opencode-go',
    report: { windows: [{ id: 'weekly', remainingPct: 50, resetsAt: '2027-01-01T00:00:00Z' }] }
  }]), null);
  assert.equal(parseMonthlyQuota(null), null);
  assert.equal(parseMonthlyQuota({}), null);
});

test('daysUntil: future date returns day count, past or invalid returns 0', () => {
  const now = new Date('2026-12-19T00:00:00Z');
  assert.equal(daysUntil('2027-01-08T00:00:00Z', now), 20);
  assert.equal(daysUntil('2026-12-18T00:00:00Z', now), 0);
  assert.equal(daysUntil('not-a-date', now), 0);
  assert.equal(daysUntil(null, now), 0);
});

test('isLowMonthlyQuota: strictly below 3 percent per day until resetsAt', () => {
  const now = new Date('2026-12-19T00:00:00Z');
  const resetsAt = '2027-01-08T00:00:00Z';
  const quota = (remainingPct) => ({ remainingPct, resetsAt });
  assert.equal(isLowMonthlyQuota(quota(28), now), true);
  assert.equal(isLowMonthlyQuota(quota(72), now), false);
  assert.equal(isLowMonthlyQuota(quota(60), now), false);
  assert.equal(isLowMonthlyQuota(quota(59.9), now), true);
  assert.equal(isLowMonthlyQuota(null, now), false);
  assert.equal(isLowMonthlyQuota(undefined, now), false);
  assert.equal(isLowMonthlyQuota({ remainingPct: 28, resetsAt: '2026-12-18T00:00:00Z' }, now), false);
  assert.deepEqual(
    coderChainFor({ now, quota: quota(28) }),
    {
      coder: 'opencode/opencode-go/subq-savant-1.4-free',
      fallbacks: ['opencode/opencode-go/muse-ember-1.1', 'opencode/opencode-go/deepseek-v4.1-flash']
    }
  );
  assert.deepEqual(coderChainFor({ now, quota: quota(72) }), coderChainForTime(now));
});

test('parseArgs: time-dependent defaults for injected off-peak and on-peak instants', () => {
  const off = parseArgs(['do the thing'], OFF_PEAK_NOW);
  assert.equal(off.coder, 'opencode/opencode-go/deepseek-v4.1-flash');
  assert.equal(off.coderExplicit, false);
  assert.equal(off.coderFallback, 'opencode/opencode-go/subq-savant-1.4-free');
  assert.deepEqual(off.coderFallbacks, [
    'opencode/opencode-go/subq-savant-1.4-free',
    'opencode/opencode-go/muse-ember-1.1'
  ]);

  const peak = parseArgs(['do the thing'], PEAK_NOW);
  assert.equal(peak.coder, 'opencode/opencode-go/subq-savant-1.4-free');
  assert.equal(peak.coderExplicit, false);
  assert.equal(peak.coderFallback, 'opencode/opencode-go/muse-ember-1.1');
  assert.deepEqual(peak.coderFallbacks, [
    'opencode/opencode-go/muse-ember-1.1',
    'opencode/opencode-go/deepseek-v4.1-flash'
  ]);

  const explicitCoder = parseArgs(['do the thing', '--coder', 'opencode/example/model'], PEAK_NOW);
  assert.equal(explicitCoder.coder, 'opencode/example/model');
  assert.equal(explicitCoder.coderExplicit, true);
  assert.deepEqual(explicitCoder.coderFallbacks, [
    'opencode/opencode-go/muse-ember-1.1',
    'opencode/opencode-go/deepseek-v4.1-flash'
  ]);

  const explicitChain = parseArgs(['do the thing', '--coder-fallbacks', 'opencode/example/a'], PEAK_NOW);
  assert.deepEqual(explicitChain.coderFallbacks, ['opencode/example/a']);
  assert.equal(explicitChain.coderFallback, 'opencode/example/a');
});

// --- unit: arg parsing -----------------------------------------------------

test('parseArgs defaults', () => {
  const o = parseArgs(['do the thing'], OFF_PEAK_NOW);
  assert.equal(o.task, 'do the thing');
  assert.equal(o.planner, 'opencode/gemini-bridge/gemini-enterprise');
  assert.equal(o.coder, 'opencode/opencode-go/deepseek-v4.1-flash');
  assert.equal(o.coderExplicit, false);
  assert.equal(o.coderFallback, 'opencode/opencode-go/subq-savant-1.4-free');
  assert.deepEqual(o.coderFallbacks, [
    'opencode/opencode-go/subq-savant-1.4-free',
    'opencode/opencode-go/muse-ember-1.1'
  ]);
  assert.equal(o.coderFreeFallbacks, 'auto');
  assert.equal(o.bridge, 'http://localhost:8765');
  assert.equal(o.timeout, '15m');
  assert.equal(o.rounds, 1);
  assert.equal(o.yes, false);
  assert.equal(o.planOnly, false);
  assert.equal(o.review, false);
  assert.equal(o.testCommand, null);
  assert.equal(o.cwd, process.cwd());
});

test('parseArgs joins bare words and accepts flags with = and with values', () => {
  const o = parseArgs(['add', 'dark', 'mode', '--cwd=/tmp/x', '--planner', 'p/model', '--yes', '--review', '--rounds=2', '--test', 'npm test', '--timeout', '5m']);
  assert.equal(o.task, 'add dark mode');
  assert.equal(o.cwd, '/tmp/x');
  assert.equal(o.planner, 'p/model');
  assert.equal(o.yes, true);
  assert.equal(o.review, true);
  assert.equal(o.rounds, 2);
  assert.equal(o.testCommand, 'npm test');
  assert.equal(o.timeout, '5m');
});

test('parseArgs: --coder-fallback defaults, custom value, and off/none disabling', () => {
  assert.equal(parseArgs(['do the thing'], OFF_PEAK_NOW).coderFallback, 'opencode/opencode-go/subq-savant-1.4-free');
  assert.deepEqual(parseArgs(['do the thing'], OFF_PEAK_NOW).coderFallbacks, [
    'opencode/opencode-go/subq-savant-1.4-free',
    'opencode/opencode-go/muse-ember-1.1'
  ]);
  assert.equal(
    parseArgs(['do the thing', '--coder-fallback', 'opencode/opencode-go/subq-savant-1.4-free'], OFF_PEAK_NOW).coderFallback,
    'opencode/opencode-go/subq-savant-1.4-free'
  );
  const single = parseArgs(['do the thing', '--coder-fallback=opencode/example/model'], OFF_PEAK_NOW);
  assert.equal(single.coderFallback, 'opencode/example/model');
  assert.deepEqual(single.coderFallbacks, ['opencode/example/model']);
  assert.equal(parseArgs(['do the thing', '--coder-fallback', 'off'], OFF_PEAK_NOW).coderFallback, null);
  assert.deepEqual(parseArgs(['do the thing', '--coder-fallback', 'off'], OFF_PEAK_NOW).coderFallbacks, []);
  assert.equal(parseArgs(['do the thing', '--coder-fallback=none'], OFF_PEAK_NOW).coderFallback, null);
  assert.deepEqual(parseArgs(['do the thing', '--coder-fallback=none'], OFF_PEAK_NOW).coderFallbacks, []);
  assert.equal(parseArgs(['do the thing', '--coder-fallback', 'OFF'], OFF_PEAK_NOW).coderFallback, null);
  assert.equal(parseArgs(['do the thing'], OFF_PEAK_NOW).coderExplicit, false);
  assert.equal(parseArgs(['do the thing', '--coder', 'opencode/example/model'], OFF_PEAK_NOW).coderExplicit, true);
});

test('parseArgs: --coder-fallbacks parses a comma list, off/none disables, and the last flag wins', () => {
  const list = parseArgs(['do the thing', '--coder-fallbacks', 'opencode/example/a, opencode/example/b , opencode/example/c']);
  assert.deepEqual(list.coderFallbacks, ['opencode/example/a', 'opencode/example/b', 'opencode/example/c']);
  assert.equal(list.coderFallback, 'opencode/example/a');

  const withEq = parseArgs(['do the thing', '--coder-fallbacks=opencode/example/a,opencode/example/b']);
  assert.deepEqual(withEq.coderFallbacks, ['opencode/example/a', 'opencode/example/b']);
  assert.equal(withEq.coderFallback, 'opencode/example/a');

  assert.equal(parseArgs(['do the thing', '--coder-fallbacks', 'off']).coderFallback, null);
  assert.deepEqual(parseArgs(['do the thing', '--coder-fallbacks', 'off']).coderFallbacks, []);
  assert.equal(parseArgs(['do the thing', '--coder-fallbacks=NONE']).coderFallback, null);
  assert.deepEqual(parseArgs(['do the thing', '--coder-fallbacks', 'None']).coderFallbacks, []);

  const singleLast = parseArgs(['do the thing', '--coder-fallbacks', 'opencode/example/a,opencode/example/b', '--coder-fallback', 'opencode/example/only']);
  assert.deepEqual(singleLast.coderFallbacks, ['opencode/example/only']);
  assert.equal(singleLast.coderFallback, 'opencode/example/only');

  const listLast = parseArgs(['do the thing', '--coder-fallback', 'opencode/example/only', '--coder-fallbacks', 'opencode/example/a, opencode/example/b']);
  assert.deepEqual(listLast.coderFallbacks, ['opencode/example/a', 'opencode/example/b']);
  assert.equal(listLast.coderFallback, 'opencode/example/a');

  const offLast = parseArgs(['do the thing', '--coder-fallbacks', 'opencode/example/a', '--coder-fallback', 'off']);
  assert.deepEqual(offLast.coderFallbacks, []);
  assert.equal(offLast.coderFallback, null);

  const onLast = parseArgs(['do the thing', '--coder-fallback', 'none', '--coder-fallbacks', 'opencode/example/a']);
  assert.deepEqual(onLast.coderFallbacks, ['opencode/example/a']);
  assert.equal(onLast.coderFallback, 'opencode/example/a');
});

test('parseArgs: coderFallbackExplicit is false by default and true for each fallback flag', () => {
  assert.equal(parseArgs(['do the thing'], OFF_PEAK_NOW).coderFallbackExplicit, false);
  assert.equal(
    parseArgs(['do the thing', '--coder-fallback', 'opencode/opencode-go/muse-ember-1.1'], OFF_PEAK_NOW).coderFallbackExplicit,
    true
  );
  assert.equal(parseArgs(['do the thing', '--coder-fallback=off'], OFF_PEAK_NOW).coderFallbackExplicit, true);
  assert.equal(
    parseArgs(['do the thing', '--coder-fallbacks', 'opencode/opencode-go/muse-ember-1.1'], OFF_PEAK_NOW).coderFallbackExplicit,
    true
  );
  assert.equal(parseArgs(['do the thing', '--coder-fallbacks=off'], OFF_PEAK_NOW).coderFallbackExplicit, true);
  assert.equal(
    parseArgs(['do the thing', '--coder', 'opencode/example/model'], OFF_PEAK_NOW).coderFallbackExplicit,
    false
  );
});

test('parseArgs: --coder-free-fallbacks defaults to auto, off/none disables, comma list parses', () => {
  assert.equal(parseArgs(['do the thing']).coderFreeFallbacks, 'auto');
  assert.equal(parseArgs(['do the thing', '--coder-free-fallbacks', 'auto']).coderFreeFallbacks, 'auto');
  assert.equal(parseArgs(['do the thing', '--coder-free-fallbacks=AUTO']).coderFreeFallbacks, 'auto');
  assert.deepEqual(parseArgs(['do the thing', '--coder-free-fallbacks', 'off']).coderFreeFallbacks, []);
  assert.deepEqual(parseArgs(['do the thing', '--coder-free-fallbacks=none']).coderFreeFallbacks, []);
  assert.deepEqual(parseArgs(['do the thing', '--coder-free-fallbacks', 'Off']).coderFreeFallbacks, []);
  assert.deepEqual(
    parseArgs(['do the thing', '--coder-free-fallbacks', 'opencode/opencode/a-free, opencode/opencode/b-free ,']).coderFreeFallbacks,
    ['opencode/opencode/a-free', 'opencode/opencode/b-free']
  );
  // only the free list is touched; the configured chain keeps its defaults
  const off = parseArgs(['do the thing', '--coder-free-fallbacks', 'off'], OFF_PEAK_NOW);
  assert.deepEqual(off.coderFallbacks, [
    'opencode/opencode-go/subq-savant-1.4-free',
    'opencode/opencode-go/muse-ember-1.1'
  ]);
  // and --coder-fallback(s) off leaves the free list on auto
  assert.equal(parseArgs(['do the thing', '--coder-fallbacks', 'off'], OFF_PEAK_NOW).coderFreeFallbacks, 'auto');
});

test('parseArgs: --help needs no task; missing task, unknown flag, bad rounds throw', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
  assert.throws(() => parseArgs([]), /missing task/);
  assert.throws(() => parseArgs(['task', '--nope']), /unknown flag --nope/);
  assert.throws(() => parseArgs(['task', '--rounds', '0']), /--rounds/);
  assert.throws(() => parseArgs(['task', '--rounds', 'two']), /--rounds/);
  assert.throws(() => parseArgs(['task', '--cwd']), /needs a value/);
});

// --- unit: text helpers ----------------------------------------------------

test('stripMarkers removes [[...]] markers', () => {
  assert.equal(stripMarkers('a [[section:scan_project_structure]] b [[x]] c'), 'a  b  c');
  assert.equal(stripMarkers('no markers'), 'no markers');
});

test('extractPlan: ```plan block, markers stripped', () => {
  const text = '[[section:scan_project_structure]]\nHere is the plan:\n\n```plan\n## Goal\nDo it.\n## Steps\n1. One.\n```\nThanks.';
  assert.equal(extractPlan(text), '## Goal\nDo it.\n## Steps\n1. One.');
  assert.equal(extractPlanBlock(text), '## Goal\nDo it.\n## Steps\n1. One.');
});

test('extractPlan: untagged fence is used when there is no ```plan block', () => {
  const text = 'Plan:\n\n```\n## Goal\nUntagged.\n```';
  assert.equal(extractPlan(text), '## Goal\nUntagged.');
  assert.equal(extractPlanBlock(text), null);
});

test('extractPlan: falls back to the whole text, null when empty', () => {
  assert.equal(extractPlan('[[m]] just prose'), 'just prose');
  assert.equal(extractPlan('   '), null);
  assert.equal(extractPlan(''), null);
});

test('extractPlan: last ```plan block wins, other fences ignored for strict extraction', () => {
  const text = '```js\ncode()\n```\n```plan\nfirst\n```\n```plan\nsecond\n```';
  assert.equal(extractPlan(text), 'second');
});

test('assistantTextsAfterLastUser takes only assistant replies after the last user message', () => {
  const items = [
    { type: 'user_message', text: 'plan please' },
    { type: 'assistant_message', text: 'old plan' },
    { type: 'tool_call', name: 'read_file', status: 'completed' },
    { type: 'user_message', text: 'review this' },
    { type: 'assistant_message', text: 'first part' },
    { type: 'assistant_message', text: 'second part' }
  ];
  assert.deepEqual(assistantTextsAfterLastUser(items), ['first part', 'second part']);
  assert.deepEqual(assistantTextsAfterLastUser([]), []);
  assert.deepEqual(assistantTextsAfterLastUser(null), []);
});

test('parseVerdict: APPROVED and CHANGES with a fix plan', () => {
  assert.deepEqual(parseVerdict('```verdict\nAPPROVED\n```'), { verdict: 'APPROVED', plan: null });
  const changed = parseVerdict('```verdict\nCHANGES\n```\n\n```plan\nFix the thing.\n```');
  assert.equal(changed.verdict, 'CHANGES');
  assert.equal(changed.plan, 'Fix the thing.');
  // fallback: bare word, markers stripped
  assert.equal(parseVerdict('[[review]] verdict: CHANGES please').verdict, 'CHANGES');
  assert.equal(parseVerdict('no verdict here').verdict, null);
});

test('bridge helpers: enterprise tab detection and status URL', () => {
  assert.equal(hasEnterpriseTab({ tabs: [{ platform: 'Gemini Enterprise', model: 'x' }] }), true);
  assert.equal(hasEnterpriseTab({ tabs: [{ platform: 'ChatGPT' }] }), false);
  assert.equal(hasEnterpriseTab({ connected: false, tabs: [] }), false);
  assert.equal(hasEnterpriseTab({ platform: 'Gemini Enterprise' }), true);
  assert.equal(hasEnterpriseTab(null), false);
  assert.equal(isGeminiBridgeProvider('opencode/gemini-bridge/gemini-enterprise'), true);
  assert.equal(isGeminiBridgeProvider('opencode/opencode-go/subq-savant-1.4-free'), false);
  assert.equal(bridgeStatusUrl('http://localhost:8765'), 'http://localhost:8765/api/status');
  assert.equal(bridgeStatusUrl('http://localhost:8765/'), 'http://localhost:8765/api/status');
  assert.equal(bridgeStatusUrl('http://localhost:8765/api/status'), 'http://localhost:8765/api/status');
});

test('small helpers: title, short model, timestamp, caps, json parsing', () => {
  assert.equal(makeTitle('plan', 'x'.repeat(60)), `plan: ${'x'.repeat(40)}`);
  assert.equal(makeTitle('code', '  spaced   task '), 'code: spaced task');
  assert.equal(shortModel('opencode/gemini-bridge/gemini-enterprise'), 'gemini-enterprise');
  assert.equal(formatTimestamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102-030405');
  assert.equal(capHead('abcdef', 3), 'abc');
  assert.equal(capTail('abcdef', 3), 'def');
  assert.deepEqual(parseJsonOutput('noise\n{"id": "a1"}\n'), { id: 'a1' });
  assert.equal(parseJsonOutput('not json'), null);
});

// --- unit: coder free fallbacks --------------------------------------------

test('freeModelsFromList: keeps -free model lines as Paseo ids, in order, no duplicates', () => {
  const text = [
    'opencode/muse-ember-1.1-free',
    '',
    'opencode-go/iceman-contributor-free',
    '   opencode/muse-ember-1.1-free   ',
    'opencode/not-free-model',
    'garbage line',
    'opencode/too/many/slashes-free',
    'opencode/model with space-free'
  ].join('\n');
  assert.deepEqual(freeModelsFromList(text), [
    'opencode/opencode/muse-ember-1.1-free',
    'opencode/opencode-go/iceman-contributor-free'
  ]);
  assert.deepEqual(freeModelsFromList(''), []);
  assert.deepEqual(freeModelsFromList(null), []);
});

test('orderFreeFallbacks: preferred order first, then remaining discovered', () => {
  assert.deepEqual(orderFreeFallbacks([]), [...DEFAULT_CODER_FREE_FALLBACKS]);
  assert.deepEqual(orderFreeFallbacks(null), [...DEFAULT_CODER_FREE_FALLBACKS]);
  assert.deepEqual(orderFreeFallbacks('nope'), [...DEFAULT_CODER_FREE_FALLBACKS]);

  const discovered = [
    'opencode/opencode/muse-ember-1.1-free',
    'opencode/opencode/custom-new-free',
    'opencode/opencode-go/iceman-contributor-free'
  ];
  assert.deepEqual(orderFreeFallbacks(discovered), [
    'opencode/opencode-go/iceman-contributor-free',
    'opencode/opencode/muse-ember-1.1-free',
    'opencode/opencode/custom-new-free'
  ]);
  assert.deepEqual(orderFreeFallbacks(['b', 'a'], ['a']), ['a', 'b']);

  // returns a copy of the defaults, not the shared array
  const copy = orderFreeFallbacks([]);
  copy.push('opencode/opencode/extra-free');
  assert.ok(!DEFAULT_CODER_FREE_FALLBACKS.includes('opencode/opencode/extra-free'));
});

test('buildCoderAttempts: flattens, drops falsy entries and duplicates', () => {
  assert.deepEqual(
    buildCoderAttempts(['a', null, 'b', 'a', '', ['c', 'b', ['d']]]),
    ['a', 'b', 'c', 'd']
  );
  assert.deepEqual(buildCoderAttempts(null), []);
  assert.deepEqual(buildCoderAttempts([]), []);
});

test('isFreeUsageLimitError matches the usage limit text case-insensitively', () => {
  assert.equal(isFreeUsageLimitError('Free usage limit reached'), true);
  assert.equal(isFreeUsageLimitError('error: FREE USAGE LIMIT REACHED for this pool'), true);
  assert.equal(isFreeUsageLimitError('rate limited'), false);
  assert.equal(isFreeUsageLimitError(''), false);
  assert.equal(isFreeUsageLimitError(null), false);
});

test('freePool extracts the opencode pool of a free provider id', () => {
  assert.equal(freePool('opencode/opencode/muse-ember-1.1-free'), 'opencode');
  assert.equal(freePool('opencode/opencode-go/iceman-contributor-free'), 'opencode-go');
  assert.equal(freePool('opencode/opencode-go/deepseek-v4.1-flash'), null);
  assert.equal(freePool('opencode/gemini-bridge/gemini-enterprise'), null);
  assert.equal(freePool('not-a-provider'), null);
  assert.equal(freePool(null), null);
});

test('prompt builders contain the required pieces', () => {
  const pp = plannerPrompt('add a flag (en español, por favor)');
  assert.match(pp, /```plan/);
  assert.match(pp, /add a flag/);
  assert.match(pp, /Do not commit/);
  assert.match(pp, /Files to change/);
  assert.match(pp, /Done when/);
  assert.match(pp, /language of the task/);

  const cp = coderPrompt('task one', '## Goal\nG');
  assert.match(cp, /## Goal\nG/);
  assert.match(cp, /Done when/);
  assert.match(cp, /Do not commit/);

  assert.match(coderFixPrompt('fix it'), /fix it/);

  const rp = reviewPrompt({ task: 't', plan: 'p', diffStat: '1 file', diff: 'diff!', testResult: 'exit 0' });
  assert.match(rp, /```verdict|verdict/);
  assert.match(rp, /APPROVED/);
  assert.match(rp, /CHANGES/);
  assert.match(rp, /diff!/);
  assert.match(rp, /exit 0/);
});

// --- integration: fake paseo + fake bridge ---------------------------------

// A tiny stand-in for the paseo CLI. Records every call (one JSON line per
// invocation) in $FAKE_PASEO_CALLS, keeps counters in $FAKE_PASEO_STATE, and
// answers run/logs/send/inspect with canned JSON. The coder "run" creates
// implemented.txt in the --cwd directory; a send to the coder creates
// fixed.txt in the process cwd (relay spawns paseo with cwd = project dir).
const FAKE_PASEO_SRC = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const callsFile = process.env.FAKE_PASEO_CALLS;
const stateFile = process.env.FAKE_PASEO_STATE;
const args = process.argv.slice(2);
if (callsFile) fs.appendFileSync(callsFile, JSON.stringify(args) + '\\n');
let state = { plannerSends: 0, coderSends: 0 };
try { state = Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf8'))); } catch {}
const save = () => { if (stateFile) fs.writeFileSync(stateFile, JSON.stringify(state)); };
function flag(name) { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; }
function positional() { return args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))); }
const cmd = args[0];
const PLAN_TEXT = '[[section:scan_project_structure]]\\nHere is the plan:\\n\\n' +
  '\`\`\`plan\\n## Goal\\nAdd the implemented file.\\n## Files to change\\n- implemented.txt (new)\\n' +
  '## Steps\\n1. Create implemented.txt.\\n## Constraints\\n- Do not commit.\\n' +
  '## Done when\\n- \`test -f implemented.txt\`\\n\`\`\`';
if (cmd === 'run') {
  const mode = flag('--mode');
  const cwd = flag('--cwd') || process.cwd();
  if (mode !== 'plan') state.coderRuns = (state.coderRuns || 0) + 1;
  const failRuns = Math.max(process.env.FAKE_PASEO_FAIL_FIRST_CODER_RUN === '1' ? 1 : 0, parseInt(process.env.FAKE_PASEO_FAIL_CODER_RUNS || '0', 10) || 0);
  if (mode !== 'plan' && state.coderRuns <= failRuns) {
    save();
    fs.writeSync(2, 'fake primary coder failure\\n');
    process.exit(1);
  }
  const freeLimitRun = parseInt(process.env.FAKE_PASEO_FREE_LIMIT_CODER_RUN || '0', 10) || 0;
  if (mode !== 'plan' && freeLimitRun && state.coderRuns === freeLimitRun) {
    save();
    fs.writeSync(2, 'Free usage limit reached for this opencode pool\\n');
    process.exit(1);
  }
  const pos = positional();
  const prompt = pos[pos.length - 1] || '';
  const id = mode === 'plan' ? 'planner-1' : 'coder-1';
  const lastErrorRun = parseInt(process.env.FAKE_PASEO_LASTERROR_CODER_RUN || '0', 10) || 0;
  const reportLastError = mode !== 'plan' && lastErrorRun && state.coderRuns === lastErrorRun;
  if (reportLastError) save();
  if (mode !== 'plan' && !reportLastError) {
    fs.writeFileSync(path.join(cwd, 'implemented.txt'), 'implemented\\n' + prompt.slice(0, 200) + '\\n');
  }
  const payload = { id, status: 'completed' };
  if (reportLastError) payload.lastError = process.env.FAKE_PASEO_LASTERROR_MESSAGE || 'Free usage limit reached (reported after completion)';
  process.stdout.write(JSON.stringify(payload) + '\\n');
} else if (cmd === 'logs') {
  const id = positional()[1];
  let items;
  if (id === 'coder-1') {
    items = [
      { type: 'user_message', text: 'implement it' },
      { type: 'assistant_message', text: 'Coder summary: implemented.txt created.' }
    ];
  } else if (state.plannerSends === 1) {
    items = [
      { type: 'user_message', text: 'plan please' },
      { type: 'assistant_message', text: PLAN_TEXT },
      { type: 'user_message', text: 'review round 1' },
      { type: 'assistant_message', text: '\`\`\`verdict\\nCHANGES\\n\`\`\`\\n\\n\`\`\`plan\\n1. Fix the missing edge case in implemented.txt.\\n\`\`\`' }
    ];
  } else if (state.plannerSends >= 2) {
    items = [
      { type: 'user_message', text: 'plan please' },
      { type: 'assistant_message', text: PLAN_TEXT },
      { type: 'user_message', text: 'review round 2' },
      { type: 'assistant_message', text: '\`\`\`verdict\\nAPPROVED\\n\`\`\`' }
    ];
  } else {
    items = [
      { type: 'user_message', text: 'plan please' },
      { type: 'assistant_message', text: PLAN_TEXT }
    ];
  }
  process.stdout.write(JSON.stringify({ agentId: id, items }) + '\\n');
} else if (cmd === 'send') {
  const pos = positional();
  const id = pos[1];
  if (id === 'planner-1') state.plannerSends += 1;
  if (id === 'coder-1') {
    state.coderSends += 1;
    fs.writeFileSync(path.join(process.cwd(), 'fixed.txt'), 'fix applied\\n');
  }
  save();
  process.stdout.write(JSON.stringify({ id, status: 'completed' }) + '\\n');
} else if (cmd === 'inspect') {
  const id = positional()[1];
  process.stdout.write(JSON.stringify({ Status: 'completed', Model: id === 'coder-1' ? 'code-model' : 'plan-model', Mode: 'build' }) + '\\n');
} else if (cmd === 'stop') {
  process.stdout.write(JSON.stringify({ ok: true }) + '\\n');
} else if (cmd === 'usage') {
  process.stdout.write(process.env.FAKE_PASEO_USAGE_JSON || '[]');
} else {
  process.stdout.write(JSON.stringify({ ok: true }) + '\\n');
}
`;

function makeTempRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Relay Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });

  const fakeBin = path.join(dir, 'fake-paseo.js');
  fs.writeFileSync(fakeBin, FAKE_PASEO_SRC);
  fs.chmodSync(fakeBin, 0o755);

  const callsFile = path.join(dir, 'fake-calls.jsonl');
  const stateFile = path.join(dir, 'fake-state.json');
  return { dir, fakeBin, callsFile, stateFile };
}

function readCalls(callsFile) {
  if (!fs.existsSync(callsFile)) return [];
  return fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Fake `opencode` binary: `opencode models` prints the given model ids.
function makeFakeOpencode(dir, lines) {
  const bin = path.join(dir, 'fake-opencode.js');
  const output = lines.length ? `${lines.join('\n')}\n` : '';
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    "'use strict';",
    "const args = process.argv.slice(2);",
    "if (args[0] === 'models') {",
    `  process.stdout.write(${JSON.stringify(output)});`,
    '}'
  ].join('\n') + '\n');
  fs.chmodSync(bin, 0o755);
  return bin;
}

function startFakeBridge(t) {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        connected: true,
        platform: 'Gemini Enterprise',
        tabs: [{ platform: 'Gemini Enterprise', model: 'Gemini Enterprise', url: 'https://vertexaisearch.cloud.google/x/home' }]
      }));
    } else {
      res.writeHead(404);
      res.end('{}');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((r) => server.close(r)));
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function runRelay({ args, cwd, fakeBin, callsFile, stateFile, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RELAY_SCRIPT, ...args], {
      cwd,
      env: {
        ...process.env,
        PASEO_BIN: fakeBin,
        FAKE_PASEO_CALLS: callsFile,
        FAKE_PASEO_STATE: stateFile,
        RELAY_NOW_ISO: '2026-12-21T00:30:00Z',
        ...(env || {})
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function findRun(calls, mode) {
  return calls.find((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === mode);
}

test('integration: --yes full run plans in plan mode, codes in build mode, saves plan, lists changed file', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const plannerRun = findRun(calls, 'plan');
  const coderRun = findRun(calls, 'build');
  assert.ok(plannerRun, 'planner run recorded');
  assert.ok(coderRun, 'coder run recorded');
  assert.equal(plannerRun[plannerRun.indexOf('--provider') + 1], 'opencode/gemini-bridge/gemini-enterprise');
  assert.equal(coderRun[coderRun.indexOf('--provider') + 1], 'opencode/opencode-go/deepseek-v4.1-flash');

  const coderPromptArg = coderRun[coderRun.length - 1];
  assert.match(coderPromptArg, /## Goal\nAdd the implemented file\./);
  assert.ok(!coderPromptArg.includes('[[section'), 'markers stripped from the plan sent to the coder');

  const plans = fs.readdirSync(path.join(dir, '.bridge', 'plans'));
  assert.equal(plans.length, 1);
  const planContent = fs.readFileSync(path.join(dir, '.bridge', 'plans', plans[0]), 'utf8');
  assert.match(planContent, /add the implemented file/);
  assert.match(planContent, /planner-1/);
  assert.match(planContent, /## Goal/);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.bridge\/$/m);

  assert.match(r.stdout, /planner-1/);
  assert.match(r.stdout, /coder-1/);
  assert.match(r.stdout, /implemented\.txt/);
  assert.match(r.stdout, /paseo logs coder-1/);
  assert.match(r.stdout, /paseo attach coder-1/);
});

test('integration: primary DeepSeek failure retries once with SubQ fallback and completes', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_FIRST_CODER_RUN: '1' }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /fallback/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 2, 'primary run plus one fallback retry');
  assert.equal(coderRuns[0][coderRuns[0].indexOf('--provider') + 1], 'opencode/opencode-go/deepseek-v4.1-flash');
  assert.equal(coderRuns[1][coderRuns[1].indexOf('--provider') + 1], 'opencode/opencode-go/subq-savant-1.4-free');
  assert.equal(coderRuns[1][coderRuns[1].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for fallback');
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'fallback coder created implemented.txt');
  assert.match(r.stdout, /coder-1/);
});

test('integration: first two coder runs fail and Ember completes third in off-peak chain order', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_CODER_RUNS: '2' }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 3, 'primary plus SubQ plus Ember');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1'
    ]
  );
  assert.equal(coderRuns[1][coderRuns[1].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for SubQ');
  assert.equal(coderRuns[2][coderRuns[2].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for Ember');
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'Ember coder created implemented.txt');
  assert.match(r.stdout, /coder-1/);
});

test('integration: all three coder attempts fail, exit nonzero, output names DeepSeek, SubQ and Ember', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes', '--coder-free-fallbacks', 'off'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_CODER_RUNS: '3' }
  });
  assert.notEqual(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /deepseek-v4\.1-flash/);
  assert.match(r.stdout + r.stderr, /subq-savant-1\.4-free/);
  assert.match(r.stdout + r.stderr, /muse-ember-1\.1/);
  assert.match(r.stdout + r.stderr, /coding failed/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 3, 'primary plus both fallbacks attempted');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1'
    ]
  );
  assert.equal(fs.existsSync(path.join(dir, 'implemented.txt')), false, 'no coder run succeeded');
});

test('integration: on-peak SubQ failure then Ember failure completes with DeepSeek third', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: {
      RELAY_NOW_ISO: '2026-12-21T02:00:00Z',
      FAKE_PASEO_FAIL_CODER_RUNS: '2'
    }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 3, 'SubQ plus Ember plus DeepSeek');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1',
      'opencode/opencode-go/deepseek-v4.1-flash'
    ]
  );
  assert.equal(coderRuns[1][coderRuns[1].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for Ember');
  assert.equal(coderRuns[2][coderRuns[2].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for DeepSeek');
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'DeepSeek coder created implemented.txt');
});

test('integration: low monthly quota runs SubQ, Ember, then DeepSeek with the free-first chain', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: {
      FAKE_PASEO_USAGE_JSON: JSON.stringify(monthlyQuotaFixture(28)),
      FAKE_PASEO_FAIL_CODER_RUNS: '2'
    }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /OpenCode Go monthly quota: 28\.0% remaining/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 3, 'SubQ plus Ember plus DeepSeek');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1',
      'opencode/opencode-go/deepseek-v4.1-flash'
    ]
  );
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'DeepSeek third created implemented.txt');
});

test('integration: high monthly quota keeps the time-based chain with DeepSeek first', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: {
      FAKE_PASEO_USAGE_JSON: JSON.stringify(monthlyQuotaFixture(72)),
      FAKE_PASEO_FAIL_CODER_RUNS: '0'
    }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /OpenCode Go monthly quota: 72\.0% remaining/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 1);
  assert.equal(
    coderRuns[0][coderRuns[0].indexOf('--provider') + 1],
    'opencode/opencode-go/deepseek-v4.1-flash'
  );
});

test('integration: low monthly quota keeps an explicit --coder first', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const r = await runRelay({
    args: [
      'add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes',
      '--coder', 'opencode/opencode-go/muse-ember-1.1'
    ],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: {
      FAKE_PASEO_USAGE_JSON: JSON.stringify(monthlyQuotaFixture(28)),
      FAKE_PASEO_FAIL_CODER_RUNS: '0'
    }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 1);
  assert.equal(
    coderRuns[0][coderRuns[0].indexOf('--provider') + 1],
    'opencode/opencode-go/muse-ember-1.1'
  );
});

test('integration: explicit --coder failure falls back to Ember next after its explicit argument', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes', '--coder', 'opencode/opencode-go/subq-savant-1.4-free'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_FIRST_CODER_RUN: '1' }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /fallback/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 2, 'explicit coder plus one fallback retry');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1'
    ]
  );
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'Ember fallback created implemented.txt');
});

test('integration: after the configured chain fails, auto-discovered free models are tried in order', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);
  const opencodeBin = makeFakeOpencode(dir, ['opencode/muse-ember-1.1-free', 'opencode-go/iceman-contributor-free']);

  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_CODER_RUNS: '3', OPENCODE_BIN: opencodeBin }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /configured coders failed; trying 2 free opencode model/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1',
      'opencode/opencode-go/iceman-contributor-free'
    ]
  );
  const providers = coderRuns.map((a) => a[a.indexOf('--provider') + 1]);
  assert.ok(
    providers.indexOf('opencode/opencode-go/iceman-contributor-free') > providers.indexOf('opencode/opencode-go/muse-ember-1.1'),
    'free model run comes after Ember'
  );
  assert.equal(coderRuns[3][coderRuns[3].length - 1], coderRuns[0][coderRuns[0].length - 1], 'same prompt reused for the free model');
  assert.ok(fs.existsSync(path.join(dir, 'implemented.txt')), 'free coder created implemented.txt');
});

test('integration: free usage limit skips the rest of that pool but still tries the other pool', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: [
      'add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes',
      '--coder-free-fallbacks',
      'opencode/opencode/model-a-free,opencode/opencode/model-b-free,opencode/opencode-go/model-c-free'
    ],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_CODER_RUNS: '3', FAKE_PASEO_FREE_LIMIT_CODER_RUN: '4' }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1',
      'opencode/opencode/model-a-free',
      'opencode/opencode-go/model-c-free'
    ]
  );
  assert.ok(!calls.some((a) => a.includes('opencode/opencode/model-b-free')), 'same-pool free model skipped, never passed to paseo');
  assert.match(r.stdout + r.stderr, /relay: skipping opencode\/opencode\/model-b-free: opencode free usage limit reached/);
});

test('integration: --coder-free-fallbacks off runs no free model after the configured chain fails', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes', '--coder-free-fallbacks', 'off'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: { FAKE_PASEO_FAIL_CODER_RUNS: '3' }
  });
  assert.notEqual(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /coding failed/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free',
      'opencode/opencode-go/muse-ember-1.1'
    ]
  );
  assert.ok(!calls.some((a) => a.includes('iceman-contributor-free')), 'no free model attempted');
});

test('integration: a completed run with lastError counts as failure and moves to the next model', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['add the implemented file', '--cwd', dir, '--bridge', bridge, '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile,
    env: {
      FAKE_PASEO_LASTERROR_CODER_RUN: '1',
      FAKE_PASEO_LASTERROR_MESSAGE: 'Free usage limit reached (reported after completion)'
    }
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /coding with opencode\/opencode-go\/deepseek-v4\.1-flash failed/);
  assert.match(r.stdout + r.stderr, /Free usage limit reached \(reported after completion\)/);

  const calls = readCalls(callsFile);
  const coderRuns = calls.filter((a) => a[0] === 'run' && a.includes('--mode') && a[a.indexOf('--mode') + 1] === 'build');
  assert.equal(coderRuns.length, 2, 'completed-with-lastError run plus the next model');
  assert.deepEqual(
    coderRuns.map((a) => a[a.indexOf('--provider') + 1]),
    [
      'opencode/opencode-go/deepseek-v4.1-flash',
      'opencode/opencode-go/subq-savant-1.4-free'
    ]
  );
});

test('integration: --plan-only never calls the coder', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['just plan this', '--cwd', dir, '--bridge', bridge, '--plan-only'],
    cwd: dir, fakeBin, callsFile, stateFile
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  assert.ok(findRun(calls, 'plan'), 'planner called');
  assert.equal(findRun(calls, 'build'), undefined, 'coder never called');
  assert.equal(fs.readdirSync(path.join(dir, '.bridge', 'plans')).length, 1);
  assert.match(r.stdout, /plan only/);
});

test('integration: --review CHANGES then APPROVED sends exactly one follow-up to the coder', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const bridge = await startFakeBridge(t);

  const r = await runRelay({
    args: ['review me', '--cwd', dir, '--bridge', bridge, '--yes', '--review', '--rounds', '2', '--test', 'test -f implemented.txt'],
    cwd: dir, fakeBin, callsFile, stateFile
  });
  assert.equal(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const calls = readCalls(callsFile);
  const sends = calls.filter((a) => a[0] === 'send');
  const coderSends = sends.filter((a) => a.includes('coder-1'));
  const plannerSends = sends.filter((a) => a.includes('planner-1'));
  assert.equal(coderSends.length, 1, 'one fix follow-up to the coder');
  assert.equal(plannerSends.length, 2, 'two review rounds');
  assert.match(coderSends[0].join(' '), /Fix the missing edge case/);
  assert.match(r.stdout, /verdict \(round 1\): CHANGES/);
  assert.match(r.stdout, /verdict \(round 2\): APPROVED/);
  assert.match(r.stdout, /verdict:\s+APPROVED/);
  assert.ok(fs.existsSync(path.join(dir, 'fixed.txt')), 'coder fix created fixed.txt');
});

test('integration: bridge down fails clearly before any paseo run', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  // Port 1 (privileged): nothing listens on it and unprivileged parallel
  // test processes cannot steal it between setup and the relay run.
  const r = await runRelay({
    args: ['do not run', '--cwd', dir, '--bridge', 'http://127.0.0.1:1', '--yes'],
    cwd: dir, fakeBin, callsFile, stateFile
  });
  assert.notEqual(r.code, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stderr + r.stdout, /bridge is down|not reachable/i);
  const calls = readCalls(callsFile);
  assert.equal(findRun(calls, 'plan'), undefined, 'planner never called');
});

test('integration: --help prints usage with examples', async (t) => {
  const { dir, fakeBin, callsFile, stateFile } = makeTempRepo(t);
  const r = await runRelay({ args: ['--help'], cwd: dir, fakeBin, callsFile, stateFile });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /npm run relay/);
  assert.match(r.stdout, /--plan-only/);
  assert.match(r.stdout, /--review/);
});
