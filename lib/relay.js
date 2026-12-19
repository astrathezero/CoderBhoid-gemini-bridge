'use strict';

const DEFAULT_PLANNER = 'opencode/gemini-bridge/gemini-enterprise';
const CODER_DEEPSEEK = 'opencode/opencode-go/deepseek-v4.1-flash';
const CODER_SUBQ = 'opencode/opencode-go/subq-savant-1.4-free';
const CODER_EMBER = 'opencode/opencode-go/muse-ember-1.1';
const DEFAULT_CODER = CODER_DEEPSEEK;
const DEFAULT_CODER_FALLBACKS = [CODER_SUBQ, CODER_EMBER];
const DEFAULT_CODER_FALLBACK = CODER_SUBQ;
const DEFAULT_CODER_FREE_FALLBACKS = [
  'opencode/opencode-go/iceman-contributor-free',
  'opencode/opencode/subq-savant-1.4-free',
  'opencode/opencode/deepseek-v4.1-flash-free',
  'opencode/opencode/mimo-v2.6-flash-free',
  'opencode/opencode/muse-ember-1.1-free',
  'opencode/opencode/hy4-flash-free',
  'opencode/opencode/nemotron-3.5-super-vl-free',
  'opencode/opencode/nemotron-3.5-lightning-free',
  'opencode/opencode/flint-v1.1-free',
  'opencode/opencode/iceman-free',
  'opencode/opencode/tidepool-alpha-free'
];
const DEFAULT_BRIDGE = 'http://localhost:8765';
const DEFAULT_TIMEOUT = '15m';

const USAGE = `Usage: npm run relay -- "<task>" [options]

Relay a task through two Paseo agents: a planner (Gemini Enterprise by
default, read-only plan mode) writes the plan, a coder agent implements it.

Arguments:
  <task>                 Task description, any language (all bare words joined)

Options:
  --cwd <dir>            Project directory (default: current directory)
  --planner <provider>   Planner provider/model (default: ${DEFAULT_PLANNER})
  --coder <provider>     Coder provider/model (default: quota-aware and
                         time-dependent. Check OpenCode Go monthly quota:
                         run paseo usage --json, read opencode-go monthly
                         remainingPct and resetsAt, divide remainingPct by
                         days until reset; below 3 -> free-first chain
                         ${CODER_SUBQ} then ${CODER_EMBER} then
                         ${CODER_DEEPSEEK}, then the free tail. Otherwise
                         by Bangkok time: peak Monday-Friday 08:00-11:00 and
                         13:00-17:00 -> ${CODER_SUBQ}; every other time
                         including weekends -> ${DEFAULT_CODER})
  --coder-fallback <p>   Coder fallback if the primary coder fails before
                         completion; single-entry chain with this provider
                         (default: next model in the active chain: low
                         quota or peak ${CODER_EMBER}, off-peak ${CODER_SUBQ};
                         off/none disables)
  --coder-fallbacks <p>  Ordered coder fallback chain, comma-separated
                         providers tried in order if the primary coder fails
                         before completion (default: low quota
                         ${[CODER_EMBER, CODER_DEEPSEEK].join(',')}; off-peak
                         ${DEFAULT_CODER_FALLBACKS.join(',')};
                         peak ${[CODER_EMBER, CODER_DEEPSEEK].join(',')};
                         off/none disables)
  --coder-free-fallbacks <v>
                         Free opencode models tried after the configured
                         coder chain fails: a comma-separated list, or auto to
                         discover them with \`opencode models\`
                         (default: auto; off/none disables)
  --bridge <url>         Bridge base URL for the status preflight
                         (default: ${DEFAULT_BRIDGE}; a full .../api/status URL also works)
  --yes                  Do not ask before sending the plan to the coder
  --plan-only            Only produce and save the plan; never call the coder
  --review               After coding, send the planner the diff (and --test
                         result) and loop on its verdict
  --rounds <n>           Max review rounds with --review (default: 1)
  --timeout <dur>        Paseo --wait-timeout for each run (default: ${DEFAULT_TIMEOUT})
  --test "<cmd>"         Command run before each review (in --cwd)
  -h, --help             Show this help
  PASEO_BIN              Env: paseo binary path (default: paseo)
  RELAY_NOW_ISO          Env: ISO date/time used to pick the quota-aware
                         time-dependent default coder chain, for example
                         2026-12-21T02:00:00Z (default: current time)
  RELAY_OPENCODE_GO_USAGE_JSON  Env: raw paseo usage --json output used
                         instead of running paseo usage --json (skips the
                         live paseo call, mainly for tests)

Examples:
  npm run relay -- "add a --json flag to the status command" --plan-only
  npm run relay -- "fix the flaky upload test" --yes
  npm run relay -- "add dark mode" --review --rounds 2 --test "npm test"
`;

// --- arg parsing -----------------------------------------------------------

const VALUE_FLAGS = {
  '--cwd': 'cwd',
  '--planner': 'planner',
  '--coder': 'coder',
  '--coder-fallback': 'coderFallback',
  '--coder-fallbacks': 'coderFallbacks',
  '--coder-free-fallbacks': 'coderFreeFallbacks',
  '--bridge': 'bridge',
  '--rounds': 'rounds',
  '--timeout': 'timeout',
  '--test': 'testCommand'
};

const BOOL_FLAGS = {
  '--yes': 'yes',
  '--plan-only': 'planOnly',
  '--review': 'review',
  '--help': 'help',
  '-h': 'help'
};

/**
 * Parses relay argv (already stripped of `node script.js`).
 * Bare words are joined into the task. Throws with a clear message on
 * unknown flags, missing values, or a missing task (unless --help).
 */
function parseArgs(argv, now = new Date()) {
  const chain = coderChainForTime(now);
  const opts = {
    task: '',
    cwd: process.cwd(),
    planner: DEFAULT_PLANNER,
    coder: chain.coder,
    coderExplicit: false,
    coderFallbackExplicit: false,
    coderFallback: chain.fallbacks[0],
    coderFallbacks: [...chain.fallbacks],
    coderFreeFallbacks: 'auto',
    bridge: DEFAULT_BRIDGE,
    yes: false,
    planOnly: false,
    review: false,
    rounds: 1,
    timeout: DEFAULT_TIMEOUT,
    testCommand: null,
    help: false
  };
  const words = [];
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let flag = arg;
    let inlineValue = null;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flag = arg.slice(0, eq);
        inlineValue = arg.slice(eq + 1);
      }
    }
    if (Object.prototype.hasOwnProperty.call(BOOL_FLAGS, flag)) {
      if (inlineValue !== null) throw new Error(`relay: flag ${flag} takes no value`);
      opts[BOOL_FLAGS[flag]] = true;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(VALUE_FLAGS, flag)) {
      let value = inlineValue;
      if (value === null) {
        if (i + 1 >= args.length) throw new Error(`relay: flag ${flag} needs a value`);
        value = args[++i];
      }
      if (value === '') throw new Error(`relay: flag ${flag} needs a value`);
      const key = VALUE_FLAGS[flag];
      if (key === 'coder') opts.coderExplicit = true;
      if (key === 'coderFallback' || key === 'coderFallbacks') opts.coderFallbackExplicit = true;
      if ((key === 'coderFallback' || key === 'coderFallbacks') && ['off', 'none'].includes(String(value).trim().toLowerCase())) {
        opts.coderFallbacks = [];
        opts.coderFallback = null;
      } else if (key === 'coderFallback') {
        opts.coderFallbacks = [value];
        opts.coderFallback = value;
      } else if (key === 'coderFallbacks') {
        const list = String(value).split(',').map((s) => s.trim()).filter(Boolean);
        opts.coderFallbacks = list;
        opts.coderFallback = list.length ? list[0] : null;
      } else if (key === 'coderFreeFallbacks') {
        const normalized = String(value).trim().toLowerCase();
        if (normalized === 'off' || normalized === 'none') {
          opts.coderFreeFallbacks = [];
        } else if (normalized === 'auto') {
          opts.coderFreeFallbacks = 'auto';
        } else {
          opts.coderFreeFallbacks = String(value).split(',').map((s) => s.trim()).filter(Boolean);
        }
      } else if (key === 'rounds') {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) throw new Error(`relay: --rounds must be a positive integer, got "${value}"`);
        opts.rounds = n;
      } else {
        opts[key] = value;
      }
      continue;
    }
    if (flag.startsWith('-') && flag !== '-') {
      throw new Error(`relay: unknown flag ${flag}\n\n${USAGE}`);
    }
    words.push(arg);
  }
  opts.task = words.join(' ').trim();
  if (!opts.help && !opts.task) {
    throw new Error(`relay: missing task\n\n${USAGE}`);
  }
  return opts;
}

// --- text helpers ----------------------------------------------------------

/** Removes internal `[[...]]` markers (e.g. `[[section:scan_project_structure]]`). */
function stripMarkers(text) {
  return String(text == null ? '' : text).replace(/\[\[[^\]\n]*\]\]/g, '');
}

/**
 * Returns the content of the LAST fenced block tagged `lang`
 * (case-insensitive), or null when there is none. `lang` may be ''
 * to match untagged fences only.
 */
function extractFencedBlock(text, lang) {
  const clean = String(text == null ? '' : text);
  const tag = lang ? lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const re = new RegExp('```' + tag + '[^\\n`]*\\n([\\s\\S]*?)```', 'gi');
  let last = null;
  let m;
  while ((m = re.exec(clean)) !== null) {
    // For lang === '', skip fences that carry a different language tag.
    if (!lang) {
      const after = clean.slice(m.index + 3, clean.indexOf('\n', m.index));
      if (after.trim() !== '') continue;
    }
    last = m[1];
  }
  return last === null ? null : last.trim();
}

/**
 * Extracts the plan from planner output: the last ```plan block, else the
 * last untagged fenced block, else the whole (marker-stripped) text.
 * Returns null for empty text.
 */
function extractPlan(text) {
  const clean = stripMarkers(text).trim();
  if (!clean) return null;
  const tagged = extractFencedBlock(clean, 'plan');
  if (tagged) return tagged;
  const untagged = extractFencedBlock(clean, '');
  if (untagged) return untagged;
  return clean;
}

/** Strict version: only a ```plan block, no fallback. Null when absent. */
function extractPlanBlock(text) {
  const clean = stripMarkers(text);
  return extractFencedBlock(clean, 'plan');
}

/**
 * Parses a review reply. Looks for APPROVED / CHANGES inside a ```verdict
 * block first, then anywhere in the text. Returns
 * `{ verdict: 'APPROVED'|'CHANGES'|null, plan: string|null }` where `plan`
 * is the ```plan block of fixes, when present.
 */
function parseVerdict(text) {
  const clean = stripMarkers(text);
  const verdictBlock = extractFencedBlock(clean, 'verdict');
  const searchIn = verdictBlock !== null ? verdictBlock : clean;
  let verdict = null;
  if (/\bAPPROVED\b/i.test(searchIn)) verdict = 'APPROVED';
  else if (/\bCHANGES\b/i.test(searchIn)) verdict = 'CHANGES';
  return { verdict, plan: extractPlanBlock(clean) };
}

/**
 * Assistant texts from a `paseo logs --json` items list that come after the
 * last user message.
 */
function assistantTextsAfterLastUser(items) {
  const list = Array.isArray(items) ? items : [];
  let lastUser = -1;
  list.forEach((item, idx) => {
    if (item && item.type === 'user_message') lastUser = idx;
  });
  const out = [];
  for (let i = lastUser + 1; i < list.length; i++) {
    const item = list[i];
    if (item && item.type === 'assistant_message' && typeof item.text === 'string' && item.text.trim()) {
      out.push(item.text);
    }
  }
  return out;
}

/** Joined assistant text after the last user message ('' when none). */
function assistantTextAfterLastUser(items) {
  return assistantTextsAfterLastUser(items).join('\n\n');
}

function capHead(text, max) {
  const s = String(text == null ? '' : text);
  return s.length <= max ? s : s.slice(0, max);
}

function capTail(text, max) {
  const s = String(text == null ? '' : text);
  return s.length <= max ? s : s.slice(s.length - max);
}

/** `plan: <task...>` / `code: <task...>` titles, task cut at `max` chars. */
function makeTitle(prefix, task, max = 40) {
  const short = String(task || '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return short ? `${prefix}: ${short}` : prefix;
}

/** Short model name for progress lines: last segment of a provider id. */
function shortModel(provider) {
  const parts = String(provider || '').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(provider || '');
}

function isGeminiBridgeProvider(provider) {
  return String(provider || '').includes('gemini-bridge/');
}

// --- coder fallbacks -------------------------------------------------------

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * True when `now` falls in a DeepSeek peak window in Bangkok time:
 * Monday to Friday, 08:00 inclusive to 11:00 exclusive, or 13:00 inclusive to
 * 17:00 exclusive. Every other time, including Saturday and Sunday, is
 * off-peak. Thailand has no daylight saving, so adding 7 hours to the UTC
 * instant and reading UTC getters gives exact Bangkok wall time.
 */
function isDeepSeekPeakTime(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const bkk = new Date(date.getTime() + BANGKOK_OFFSET_MS);
  const day = bkk.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = bkk.getUTCHours() * 60 + bkk.getUTCMinutes();
  return (minutes >= 8 * 60 && minutes < 11 * 60) || (minutes >= 13 * 60 && minutes < 17 * 60);
}

/**
 * Core coder chain for the given moment: off-peak DeepSeek -> SubQ -> Ember,
 * peak SubQ -> Ember -> DeepSeek.
 */
function coderChainForTime(now = new Date()) {
  if (isDeepSeekPeakTime(now)) {
    return { coder: CODER_SUBQ, fallbacks: [CODER_EMBER, CODER_DEEPSEEK] };
  }
  return { coder: CODER_DEEPSEEK, fallbacks: [CODER_SUBQ, CODER_EMBER] };
}

/**
 * Reads the opencode-go monthly quota from `paseo usage --json` output.
 * `input` may be the parsed array or raw JSON text. Returns
 * `{ remainingPct, resetsAt }`, or null when missing or invalid.
 */
function parseMonthlyQuota(input) {
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(data)) return null;
  const entry = data.find((item) => item && item.sourceId === 'opencode-go');
  if (!entry || !entry.report || !Array.isArray(entry.report.windows)) return null;
  const monthly = entry.report.windows.find((win) => win && win.id === 'monthly');
  if (!monthly) return null;
  const { remainingPct, resetsAt } = monthly;
  if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct)) return null;
  if (typeof resetsAt !== 'string' || !resetsAt.trim() || Number.isNaN(new Date(resetsAt).getTime())) return null;
  return { remainingPct, resetsAt };
}

/**
 * Days from `now` until `dateLike`, or 0 for invalid or past dates.
 */
function daysUntil(dateLike, now = new Date()) {
  const target = dateLike instanceof Date ? dateLike : new Date(dateLike);
  const base = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(target.getTime()) || Number.isNaN(base.getTime())) return 0;
  const diff = target.getTime() - base.getTime();
  if (diff <= 0) return 0;
  return diff / (24 * 60 * 60 * 1000);
}

/**
 * True when the monthly quota is valid, days until reset is positive, and
 * remainingPct divided by days is strictly below `thresholdPct` (default 3).
 */
function isLowMonthlyQuota(quota, now = new Date(), thresholdPct = 3) {
  if (!quota || typeof quota !== 'object') return false;
  const { remainingPct, resetsAt } = quota;
  if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct)) return false;
  if (typeof resetsAt !== 'string' || !resetsAt.trim() || Number.isNaN(new Date(resetsAt).getTime())) return false;
  const days = daysUntil(resetsAt, now);
  if (!(days > 0)) return false;
  return remainingPct / days < thresholdPct;
}

/**
 * Quota-aware coder chain: free-first (SubQ -> Ember -> DeepSeek) when the
 * monthly quota is low, otherwise the Bangkok time-based chain.
 */
function coderChainFor({ now = new Date(), quota = null } = {}) {
  if (isLowMonthlyQuota(quota, now)) {
    return { coder: CODER_SUBQ, fallbacks: [CODER_EMBER, CODER_DEEPSEEK] };
  }
  return coderChainForTime(now);
}

/**
 * Paseo provider ids for the free models listed by `opencode models` output
 * (one model id per line), in output order and without duplicates.
 */
function freeModelsFromList(text) {
  const out = [];
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+-free$/.test(trimmed)) continue;
    const provider = `opencode/${trimmed}`;
    if (!out.includes(provider)) out.push(provider);
  }
  return out;
}

/**
 * Preferred free fallbacks first (in `preferred` order) when they were
 * discovered, then the remaining discovered ones in their own order. An
 * empty or non-array `discovered` yields a copy of `preferred`.
 */
function orderFreeFallbacks(discovered, preferred = DEFAULT_CODER_FREE_FALLBACKS) {
  const pref = Array.isArray(preferred) ? preferred : DEFAULT_CODER_FREE_FALLBACKS;
  if (!Array.isArray(discovered) || discovered.length === 0) return [...pref];
  const available = new Set(discovered);
  const ordered = pref.filter((provider) => available.has(provider));
  for (const provider of discovered) {
    if (!pref.includes(provider)) ordered.push(provider);
  }
  return ordered;
}

/**
 * Flattens an attempt list (nested arrays allowed), dropping falsy entries
 * and duplicates; the first occurrence wins.
 */
function buildCoderAttempts(list) {
  const flat = (Array.isArray(list) ? list : []).flat(Infinity);
  const attempts = [];
  for (const entry of flat) {
    if (!entry || attempts.includes(entry)) continue;
    attempts.push(entry);
  }
  return attempts;
}

/** True when an error message reports an exhausted free usage quota. */
function isFreeUsageLimitError(message) {
  return /free usage limit reached/i.test(String(message == null ? '' : message));
}

/**
 * Free pool (`opencode` or `opencode-go`) a Paseo provider id belongs to,
 * or null when it is not a `...-free` model id.
 */
function freePool(provider) {
  const match = String(provider == null ? '' : provider).match(/^opencode\/([^/]+)\/.+-free$/);
  return match ? match[1] : null;
}

/** Normalizes a bridge base URL (or full status URL) to the status endpoint. */
function bridgeStatusUrl(bridge) {
  const base = String(bridge || DEFAULT_BRIDGE).replace(/\/+$/, '');
  return base.endsWith('/api/status') ? base : `${base}/api/status`;
}

/** True when a `/api/status` payload lists a connected Gemini Enterprise tab. */
function hasEnterpriseTab(status) {
  if (!status || typeof status !== 'object') return false;
  const isEnterprise = (tab) => {
    if (!tab || typeof tab !== 'object') return false;
    const haystack = `${tab.platform || ''} ${tab.model || ''} ${tab.url || ''}`.toLowerCase();
    return haystack.includes('enterprise') || haystack.includes('vertex');
  };
  if (Array.isArray(status.tabs) && status.tabs.some(isEnterprise)) return true;
  if (isEnterprise(status)) return true;
  return false;
}

/** Local-time `YYYYMMDD-HHMMSS` stamp for plan file names. */
function formatTimestamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Extracts the plan from an edited plan file: a ```plan block if present,
 * else the text under a `## Plan` heading, else the whole file.
 */
function extractPlanFromFile(content) {
  const text = String(content == null ? '' : content);
  const block = extractPlanBlock(text);
  if (block) return block;
  const heading = text.match(/^##\s*Plan\s*$/im);
  if (heading) {
    const rest = text.slice(heading.index + heading[0].length).trim();
    if (rest) return rest;
  }
  return text.trim();
}

/** Parses CLI JSON output, tolerating a preamble before the JSON object. */
function parseJsonOutput(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

// --- prompt builders -------------------------------------------------------

function plannerPrompt(task) {
  return [
    `Plan the following coding task for this project. First read the project with your read-only tools (list files, read the relevant sources) so the plan names real files and follows the existing patterns. Do not edit anything.`,
    ``,
    `Task: ${task}`,
    ``,
    `Answer in the language of the task, and reply with ONE fenced block tagged \`plan\` holding the plan a coding agent will implement. Structure the plan exactly like this:`,
    ``,
    '```plan',
    '## Goal',
    '<one or two sentences: what done looks like>',
    '## Files to change',
    '<file paths, one per line, with what changes in each>',
    '## Steps',
    '<numbered implementation steps, in order>',
    '## Constraints',
    '- Do not commit.',
    '- Keep unrelated code untouched; follow the existing style and patterns.',
    '## Done when',
    '<the exact commands to run to prove it works, e.g. `npm test`>',
    '```',
    ``,
    `Put nothing outside the \`\`\`plan block except at most one short sentence before it.`
  ].join('\n');
}

function coderPrompt(task, plan) {
  return [
    `Implement the plan below in this project.`,
    ``,
    `Task: ${task}`,
    ``,
    `## Plan`,
    `<<<PLAN>>>`,
    String(plan || '').trim(),
    `<<<END PLAN>>>`,
    ``,
    `Instructions:`,
    `- Follow the plan step by step; keep unrelated code untouched and follow the existing style.`,
    `- When the implementation is done, run the "Done when" commands from the plan and fix anything they uncover.`,
    `- Do not commit.`,
    `- Finish with a short summary: what changed, which files, and the results of the "Done when" commands.`
  ].join('\n');
}

function coderFixPrompt(fixPlan) {
  return [
    `The planner reviewed your changes and requested fixes. Apply them now.`,
    ``,
    String(fixPlan || '').trim(),
    ``,
    `Instructions:`,
    `- Make only the requested fixes; keep everything else as it is.`,
    `- Re-run the plan's "Done when" commands after fixing.`,
    `- Do not commit.`,
    `- Finish with a short summary of what you changed.`
  ].join('\n');
}

function reviewPrompt({ task, plan, diffStat, diff, testResult } = {}) {
  const parts = [
    `Review the coder agent's changes for the task below against the plan you wrote.`,
    ``,
    `Task: ${task}`,
    ``,
    `## Your plan`,
    String(plan || '').trim(),
    ``,
    `## Changes (\`git diff --stat\`)`,
    String(diffStat || '').trim() || '(no diff)',
    ``,
    `## Diff`,
    String(diff || '').trim() || '(no diff)'
  ];
  if (testResult) {
    parts.push('', `## Test result`, String(testResult).trim());
  }
  parts.push(
    ``,
    `Reply with a fenced block tagged \`verdict\` containing exactly one word: \`APPROVED\` if the changes implement the plan and the tests pass, or \`CHANGES\` if they do not.`,
    `If \`CHANGES\`, follow it with a fenced block tagged \`plan\` listing the concrete fixes for the coder agent.`
  );
  return parts.join('\n');
}

module.exports = {
  DEFAULT_PLANNER,
  DEFAULT_CODER,
  DEFAULT_CODER_FALLBACKS,
  DEFAULT_CODER_FALLBACK,
  DEFAULT_CODER_FREE_FALLBACKS,
  DEFAULT_BRIDGE,
  DEFAULT_TIMEOUT,
  USAGE,
  parseArgs,
  stripMarkers,
  extractFencedBlock,
  extractPlan,
  extractPlanBlock,
  parseVerdict,
  assistantTextsAfterLastUser,
  assistantTextAfterLastUser,
  capHead,
  capTail,
  makeTitle,
  shortModel,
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
  hasEnterpriseTab,
  formatTimestamp,
  extractPlanFromFile,
  parseJsonOutput,
  plannerPrompt,
  coderPrompt,
  coderFixPrompt,
  reviewPrompt
};
