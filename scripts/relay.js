#!/usr/bin/env node
'use strict';

/**
 * relay — planner agent writes the plan, coder agent implements it (via Paseo).
 *
 *   npm run relay -- "<task>" [--yes] [--plan-only] [--review] [--test "<cmd>"]
 *
 * All Paseo calls go through spawn() with argument arrays (never a shell
 * string); the binary comes from $PASEO_BIN (default `paseo`).
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const http = require('node:http');
const https = require('node:https');
const { spawn, spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const {
  USAGE,
  DEFAULT_CODER_FREE_FALLBACKS,
  parseArgs,
  extractPlan,
  extractPlanFromFile,
  parseVerdict,
  assistantTextAfterLastUser,
  stripMarkers,
  capHead,
  capTail,
  makeTitle,
  shortModel,
  isGeminiBridgeProvider,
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
  hasEnterpriseTab,
  formatTimestamp,
  parseJsonOutput,
  plannerPrompt,
  coderPrompt,
  coderFixPrompt,
  reviewPrompt
} = require('../lib/relay');

const PASEO_BIN = process.env.PASEO_BIN || 'paseo';

// Agent currently being waited on, so Ctrl-C can stop it before exiting.
let activeAgentId = null;
let activeChild = null;
let activeCwd = null;
let stopping = false;

function stopActiveAgentSync() {
  try {
    if (activeAgentId) {
      spawnSync(PASEO_BIN, ['stop', activeAgentId], { stdio: 'ignore', timeout: 10000 });
    } else if (activeCwd) {
      spawnSync(PASEO_BIN, ['stop', '--cwd', activeCwd], { stdio: 'ignore', timeout: 10000 });
    }
  } catch {
    // best effort only
  }
}

process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\n[relay] interrupted; stopping the running agent…');
  stopActiveAgentSync();
  if (activeChild) {
    try { activeChild.kill('SIGKILL'); } catch { /* already gone */ }
  }
  process.exit(130);
});

// --- small io helpers ------------------------------------------------------

function runProcess(bin, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: cwd || process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    activeChild = child;
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => {
      if (activeChild === child) activeChild = null;
      if (err && err.code === 'ENOENT') {
        reject(new Error(`paseo binary not found: ${bin} (set PASEO_BIN to its full path)`));
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      resolve({ code, stdout, stderr });
    });
  });
}

async function paseo(args, { cwd } = {}) {
  const res = await runProcess(PASEO_BIN, args, { cwd });
  if (res.code !== 0) {
    const detail = capTail((res.stderr || res.stdout || '').trim(), 2000);
    throw new Error(`paseo ${args[0]} failed (exit ${res.code})${detail ? `: ${detail}` : ''}`);
  }
  return res.stdout;
}

async function git(args, cwd) {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 10 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    if (err && typeof err.stdout === 'string') {
      if (err.code !== undefined && err.code !== null && err.code !== 0 && args[0] === 'diff') return err.stdout || '';
      return err.stdout || '';
    }
    return '';
  }
}

function startProgress(label) {
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  console.log(label);
  const timer = setInterval(() => {
    console.log(`${label} (${elapsed()}s)`);
  }, 15000);
  timer.unref();
  return () => {
    clearInterval(timer);
    return elapsed();
  };
}

function fetchJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { timeout: timeoutMs, headers: { accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode} from ${url}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error(`non-JSON response from ${url}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timed out contacting ${url}`)));
    req.on('error', reject);
  });
}

async function checkBridge(bridgeUrl) {
  const statusUrl = bridgeStatusUrl(bridgeUrl);
  let status;
  try {
    status = await fetchJson(statusUrl);
  } catch (err) {
    throw new Error(
      `bridge is down or not reachable at ${statusUrl} (${err.message}). ` +
      `Start the Gemini bridge (npm start) and connect a Gemini Enterprise tab in Chrome, or pass --bridge <url>.`
    );
  }
  if (!hasEnterpriseTab(status)) {
    throw new Error(
      `bridge is up at ${statusUrl} but no Gemini Enterprise tab is connected. ` +
      `Open a Gemini Enterprise tab in Chrome with the bridge extension connected, then retry.`
    );
  }
  return status;
}

// --- paseo agent helpers ---------------------------------------------------

// `paseo run` prints its JSON only when the agent finishes, so the agent id
// is unknown until then; Ctrl-C falls back to `paseo stop --cwd` in that window.
async function runAgent({ provider, mode, cwd, title, timeout, prompt }) {
  activeCwd = cwd;
  const previousId = activeAgentId;
  activeAgentId = null;
  try {
    const out = await paseo(
      ['run', '--provider', provider, '--mode', mode, '--cwd', cwd, '--title', title, '--wait-timeout', timeout, '--json', prompt],
      { cwd }
    );
    const parsed = parseJsonOutput(out);
    const id = parsed && (parsed.id || parsed.agentId);
    const status = parsed && parsed.status;
    if (!id) {
      throw new Error(`paseo run (${title}) returned no agent id: ${capTail(out.trim(), 500)}`);
    }
    activeAgentId = id;
    if (status && !['completed', 'idle', 'done', 'success'].includes(String(status).toLowerCase())) {
      throw new Error(`agent ${id} finished with status "${status}" instead of completed`);
    }
    const reportedError = parsed
      ? [parsed.error, parsed.lastError].find((value) => typeof value === 'string' && value.trim())
      : null;
    if (reportedError) {
      throw new Error(`agent ${id} reported an error: ${reportedError.trim()}`);
    }
    return { id, status: status || 'completed', raw: parsed };
  } finally {
    if (!activeAgentId) activeAgentId = previousId;
  }
}

async function agentAssistantText(id, cwd) {
  const out = await paseo(['logs', id, '--json'], { cwd });
  const parsed = parseJsonOutput(out);
  const items = parsed && (parsed.items || parsed.log || parsed.entries);
  return assistantTextAfterLastUser(Array.isArray(items) ? items : []);
}

// Sends a follow-up and returns the assistant text that answers it
// (from `paseo logs` after the send; the send JSON is the fallback).
async function sendAndCollect(id, prompt, cwd) {
  activeAgentId = id;
  activeCwd = cwd;
  const out = await paseo(['send', id, prompt, '--json'], { cwd });
  let text = await agentAssistantText(id, cwd);
  if (!text.trim()) {
    const parsed = parseJsonOutput(out);
    const candidate = parsed && (parsed.text || parsed.message || (parsed.lastMessage && parsed.lastMessage.text));
    if (typeof candidate === 'string') text = candidate;
  }
  return stripMarkers(text);
}

// --- plan file -------------------------------------------------------------

function planFileContent({ task, plannerId, plan }) {
  return [
    `# Relay plan`,
    ``,
    `- Task: ${task}`,
    `- Planner agent: ${plannerId}`,
    `- Created: ${formatTimestamp()}`,
    ``,
    `## Plan`,
    ``,
    '```plan',
    plan,
    '```',
    ``
  ].join('\n');
}

function ensureGitignore(cwd) {
  const target = path.join(cwd, '.gitignore');
  let current = '';
  try {
    current = fs.readFileSync(target, 'utf8');
  } catch {
    current = '';
  }
  const lines = current.split(/\r?\n/);
  if (lines.some((line) => line.trim() === '.bridge/')) return;
  const needsNewline = current.length > 0 && !current.endsWith('\n');
  fs.writeFileSync(target, `${current}${needsNewline ? '\n' : ''}.bridge/\n`);
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(String(answer || '').trim());
    });
    rl.on('close', () => resolve(''));
  });
}

async function openEditor(file) {
  const editor = process.env.EDITOR || 'vi';
  await new Promise((resolve, reject) => {
    const child = spawn(editor, [file], { stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 || code === null) resolve();
      else reject(new Error(`editor "${editor}" exited with code ${code}`));
    });
  });
}

// --- test command ----------------------------------------------------------

function runShellCommand(command, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('error', (err) => resolve({ code: 1, output: String(err && err.message || err) }));
    child.on('close', (code) => resolve({ code: code === null ? 1 : code, output: out }));
  });
}

async function collectTestResult(testCommand, cwd) {
  const { code, output } = await runShellCommand(testCommand, cwd);
  return `Command: ${testCommand}\nExit code: ${code}\n--- output (tail) ---\n${capTail(output, 4000)}`;
}

// Free fallbacks: resolved lazily, only after every configured attempt failed.
// 'auto' discovers the free models available to this opencode workspace.
async function resolveFreeFallbacks(opts) {
  if (Array.isArray(opts.coderFreeFallbacks)) return opts.coderFreeFallbacks;
  try {
    const bin = process.env.OPENCODE_BIN || 'opencode';
    const { stdout } = await execFileAsync(bin, ['models'], { timeout: 30000, maxBuffer: 10 * 1024 * 1024 });
    return orderFreeFallbacks(freeModelsFromList(stdout));
  } catch {
    return [...DEFAULT_CODER_FREE_FALLBACKS];
  }
}

// Best-effort OpenCode Go monthly quota for the quota-aware coder chain.
// RELAY_OPENCODE_GO_USAGE_JSON supplies raw paseo usage --json output instead
// of running the CLI (for tests). Never fails the run.
async function resolveMonthlyQuota(cwd) {
  try {
    const override = process.env.RELAY_OPENCODE_GO_USAGE_JSON;
    const raw = override !== undefined && override !== null && override !== ''
      ? override
      : await paseo(['usage', '--json'], { cwd });
    return parseMonthlyQuota(raw);
  } catch {
    return null;
  }
}

// --- main flow -------------------------------------------------------------

async function main(argv) {
  const envNow = process.env.RELAY_NOW_ISO ? new Date(process.env.RELAY_NOW_ISO) : null;
  const now = envNow && !Number.isNaN(envNow.getTime()) ? envNow : new Date();
  let opts;
  try {
    opts = parseArgs(argv, now);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  const cwd = path.resolve(opts.cwd);
  activeCwd = cwd;

  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    console.error(`relay: --cwd does not exist or is not a directory: ${cwd}`);
    return 1;
  }

  // 1. Preflight: a gemini-bridge planner needs the bridge + an Enterprise tab.
  if (isGeminiBridgeProvider(opts.planner)) {
    console.log(`[preflight] checking bridge at ${bridgeStatusUrl(opts.bridge)}…`);
    try {
      await checkBridge(opts.bridge);
    } catch (err) {
      console.error(`relay: ${err.message}`);
      return 1;
    }
    console.log('[preflight] bridge up, Gemini Enterprise tab connected');
  }

  // 2. Plan.
  const stopPlanProgress = startProgress(`[1/4] planning with ${shortModel(opts.planner)}…`);
  activeAgentId = null;
  let planner;
  try {
    planner = await runAgent({
      provider: opts.planner,
      mode: 'plan',
      cwd,
      title: makeTitle('plan', opts.task),
      timeout: opts.timeout,
      prompt: plannerPrompt(opts.task)
    });
  } catch (err) {
    stopPlanProgress();
    console.error(`relay: planning failed: ${err.message}`);
    return 1;
  }
  stopPlanProgress();
  console.log(`[1/4] planner agent: ${planner.id}`);

  let assistantText;
  try {
    assistantText = await agentAssistantText(planner.id, cwd);
  } catch (err) {
    console.error(`relay: could not read planner logs (${planner.id}): ${err.message}`);
    return 1;
  }
  let plan = extractPlan(assistantText);
  if (!plan) {
    console.error(`relay: planner ${planner.id} produced no plan (empty assistant reply). Logs: paseo logs ${planner.id}`);
    return 1;
  }

  // 3. Save + show.
  ensureGitignore(cwd);
  const plansDir = path.join(cwd, '.bridge', 'plans');
  fs.mkdirSync(plansDir, { recursive: true });
  const planPath = path.join(plansDir, `${formatTimestamp()}.md`);
  const writePlanFile = (currentPlan) =>
    fs.writeFileSync(planPath, planFileContent({ task: opts.task, plannerId: planner.id, plan: currentPlan }));
  writePlanFile(plan);

  console.log(`\n--- plan (${planPath}) ---\n${plan}\n--- end plan ---`);
  console.log(`Plan saved to ${planPath}`);

  if (opts.planOnly) {
    await printSummary({ plannerId: planner.id, coderId: null, verdict: null, planPath, cwd, note: 'plan only (coder not called)' });
    return 0;
  }

  if (!opts.yes) {
    for (;;) {
      const answer = await ask('Send this plan to the coder? [y/N/e] ');
      const choice = answer.toLowerCase();
      if (choice === 'y' || choice === 'yes') break;
      if (choice === 'e') {
        try {
          await openEditor(planPath);
        } catch (err) {
          console.error(`relay: editor failed: ${err.message}`);
          continue;
        }
        const edited = extractPlanFromFile(fs.readFileSync(planPath, 'utf8'));
        if (!edited) {
          console.error('relay: edited plan is empty; keeping the previous plan text');
          writePlanFile(plan);
        } else {
          plan = edited;
          writePlanFile(plan);
        }
        console.log(`\n--- edited plan ---\n${plan}\n--- end plan ---`);
        continue;
      }
      console.log('Not sent. Plan kept at ' + planPath);
      await printSummary({ plannerId: planner.id, coderId: null, verdict: null, planPath, cwd, note: 'coder not called (declined)' });
      return 0;
    }
  }

  // 4. Code.
  if (!opts.coderExplicit && !opts.coderFallbackExplicit) {
    const quota = await resolveMonthlyQuota(cwd);
    if (quota) {
      const days = daysUntil(quota.resetsAt, now);
      const perDay = days > 0 ? quota.remainingPct / days : null;
      const low = isLowMonthlyQuota(quota, now);
      console.log(
        `[2/4] OpenCode Go monthly quota: ${quota.remainingPct.toFixed(1)}% remaining, ` +
        `${days.toFixed(2)} day(s) until reset` +
        (perDay === null ? '' : `, ${perDay.toFixed(2)}%/day`) +
        ` -> ${low ? 'below 3, free-first chain' : '3 or more, time-based chain'}`
      );
    } else {
      console.log('[2/4] OpenCode Go monthly quota unavailable; using time-based chain');
    }
    const chain = coderChainFor({ now, quota });
    opts.coder = chain.coder;
    opts.coderFallback = chain.fallbacks.length ? chain.fallbacks[0] : null;
    opts.coderFallbacks = [...chain.fallbacks];
  }
  activeAgentId = null;
  const coderTitle = makeTitle('code', opts.task);
  const coderPromptText = coderPrompt(opts.task, plan);

  let fallbackChain;
  if (Array.isArray(opts.coderFallbacks)) {
    fallbackChain = opts.coderFallbacks;
  } else if (opts.coderFallback) {
    fallbackChain = [opts.coderFallback];
  } else {
    fallbackChain = [];
  }

  // Explicit or default coder first, then the configured chain, then the
  // free opencode fallbacks (resolved lazily once the configured ones fail).
  const attempts = buildCoderAttempts([opts.coder, ...fallbackChain]);
  let freeResolved = false;

  let stopCodeProgress = null;
  const beginCodeProgress = (provider) => {
    if (stopCodeProgress) stopCodeProgress();
    stopCodeProgress = startProgress(`[2/4] coding with ${shortModel(provider)}…`);
  };
  const endCodeProgress = () => {
    if (stopCodeProgress) {
      stopCodeProgress();
      stopCodeProgress = null;
    }
  };

  let coder = null;
  const failures = [];
  const exhaustedPools = new Set();
  let index = 0;
  for (;;) {
    if (index >= attempts.length) {
      if (freeResolved) break;
      freeResolved = true;
      const freeList = await resolveFreeFallbacks(opts);
      const merged = buildCoderAttempts(attempts.concat(freeList));
      const added = merged.length - attempts.length;
      attempts.length = 0;
      attempts.push(...merged);
      if (added > 0) {
        console.log(`[2/4] configured coders failed; trying ${added} free opencode model(s)…`);
      }
      continue;
    }
    const provider = attempts[index++];
    const pool = freePool(provider);
    if (pool && exhaustedPools.has(pool)) {
      console.error(`relay: skipping ${provider}: ${pool} free usage limit reached`);
      failures.push({ provider, skipped: true, error: new Error(`${pool} free usage limit reached`) });
      continue;
    }
    beginCodeProgress(provider);
    try {
      coder = await runAgent({
        provider,
        mode: 'build',
        cwd,
        title: coderTitle,
        timeout: opts.timeout,
        prompt: coderPromptText
      });
      break;
    } catch (err) {
      endCodeProgress();
      failures.push({ provider, error: err });
      console.error(`relay: coding with ${provider} failed: ${err.message}`);
      if (isFreeUsageLimitError(err.message) && pool) exhaustedPools.add(pool);
      if (index < attempts.length) {
        const next = attempts[index];
        console.log(`[2/4] retrying coding with fallback ${shortModel(next)} (${next})…`);
      }
    }
  }
  endCodeProgress();
  if (!coder) {
    console.error(
      `relay: coding failed (${failures.map((f) => `${f.provider}: ${f.error.message}`).join('; ')})`
    );
    return 1;
  }
  console.log(`[2/4] coder agent: ${coder.id}`);

  // 5. Review (optional).
  let verdict = null;
  if (opts.review) {
    for (let round = 1; round <= opts.rounds; round++) {
      console.log(`[3/4] reviewing (round ${round}/${opts.rounds}) with ${shortModel(opts.planner)}…`);
      const diffStat = await git(['diff', '--stat'], cwd);
      const diff = await git(['diff'], cwd);
      let testResult = null;
      if (opts.testCommand) {
        console.log(`[3/4] running test command: ${opts.testCommand}`);
        testResult = await collectTestResult(opts.testCommand, cwd);
      }
      const prompt = reviewPrompt({
        task: opts.task,
        plan,
        diffStat: capHead(diffStat, 40000),
        diff: capHead(diff, 40000),
        testResult
      });
      let reply;
      try {
        reply = await sendAndCollect(planner.id, prompt, cwd);
      } catch (err) {
        console.error(`relay: review failed: ${err.message}`);
        return 1;
      }
      const parsed = parseVerdict(reply);
      verdict = parsed.verdict;
      if (!verdict) {
        console.error(`relay: planner ${planner.id} gave no APPROVED/CHANGES verdict in round ${round}. Logs: paseo logs ${planner.id}`);
        await printSummary({ plannerId: planner.id, coderId: coder.id, verdict: null, planPath, cwd, note: 'no verdict parsed' });
        return 1;
      }
      console.log(`[3/4] verdict (round ${round}): ${verdict}`);
      if (verdict === 'APPROVED') break;
      // CHANGES
      if (round >= opts.rounds) break;
      const fixes = parsed.plan || reply;
      console.log(`[3/4] sending fixes to coder ${coder.id}…`);
      try {
        await sendAndCollect(coder.id, coderFixPrompt(fixes), cwd);
      } catch (err) {
        console.error(`relay: sending fixes to the coder failed: ${err.message}`);
        return 1;
      }
    }
  }

  // 6. Summary.
  await printSummary({ plannerId: planner.id, coderId: coder.id, verdict, planPath, cwd });
  if (opts.review && verdict !== 'APPROVED') return 1;
  return 0;
}

async function printSummary({ plannerId, coderId, verdict, planPath, cwd, note }) {
  console.log(`[4/4] summary`);
  if (plannerId) console.log(`  planner agent: ${plannerId}`);
  if (coderId) console.log(`  coder agent:   ${coderId}`);
  if (verdict) console.log(`  verdict:       ${verdict}`);
  if (note) console.log(`  note:          ${note}`);
  console.log(`  plan:          ${planPath}`);
  const status = await git(['status', '--short'], cwd);
  console.log(`  changed files (git status --short):`);
  console.log(status.trim() ? status.trimEnd().split('\n').map((l) => `    ${l}`).join('\n') : '    (none)');
  console.log(`  inspect with:`);
  if (plannerId) console.log(`    paseo logs ${plannerId}    paseo attach ${plannerId}`);
  if (coderId) console.log(`    paseo logs ${coderId}    paseo attach ${coderId}`);
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code || 0))
    .catch((err) => {
      console.error(`relay: ${err && err.message ? err.message : err}`);
      process.exit(1);
    });
}

module.exports = { main };
