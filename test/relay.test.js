'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const {
  parseArgs,
  stripMarkers,
  extractPlan,
  extractPlanBlock,
  parseVerdict,
  assistantTextsAfterLastUser,
  hasEnterpriseTab,
  isGeminiBridgeProvider,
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

// --- unit: arg parsing -----------------------------------------------------

test('parseArgs defaults', () => {
  const o = parseArgs(['do the thing']);
  assert.equal(o.task, 'do the thing');
  assert.equal(o.planner, 'opencode/gemini-bridge/gemini-enterprise');
  assert.equal(o.coder, 'opencode/opencode-go/muse-ember-1.1-free');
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
  assert.equal(isGeminiBridgeProvider('opencode/opencode-go/muse-ember-1.1-free'), false);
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
  const pos = positional();
  const prompt = pos[pos.length - 1] || '';
  const id = mode === 'plan' ? 'planner-1' : 'coder-1';
  if (mode !== 'plan') {
    fs.writeFileSync(path.join(cwd, 'implemented.txt'), 'implemented\\n' + prompt.slice(0, 200) + '\\n');
  }
  process.stdout.write(JSON.stringify({ id, status: 'completed' }) + '\\n');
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

function runRelay({ args, cwd, fakeBin, callsFile, stateFile }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RELAY_SCRIPT, ...args], {
      cwd,
      env: {
        ...process.env,
        PASEO_BIN: fakeBin,
        FAKE_PASEO_CALLS: callsFile,
        FAKE_PASEO_STATE: stateFile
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
  assert.equal(coderRun[coderRun.indexOf('--provider') + 1], 'opencode/opencode-go/muse-ember-1.1-free');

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
