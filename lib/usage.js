'use strict';

/**
 * Token accounting for bridged requests.
 *
 * Webchats report no token counts, so every number here is an estimate:
 * ceil(chars / 4), the same rule as /v1/messages/count_tokens.
 *
 * "Cache" maps onto thread continuation. When the bridge continues a webchat
 * conversation it sends only the delta; the rest of the transcript the
 * harness resent is already held by the webchat, which is what a prompt
 * cache read is. A fresh conversation the bridge will continue later is the
 * cache write.
 *
 *   input_tokens                 transcript tokens neither read from nor written to that "cache"
 *   cache_read_input_tokens      transcript the webchat already held (not sent again)
 *   cache_creation_input_tokens  transcript sent to open a conversation kept for continuation
 *   output_tokens                reply tokens (all webchat replies, tool-call fixes included)
 *   sent_tokens                  what actually went to the webchat (prompt + fix prompts)
 *
 * input + cache_read + cache_creation = the full transcript the harness sent.
 */

const fs = require('fs');
const path = require('path');

function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/**
 * @param {object} o
 * @param {string} o.fullText     the full transcript prompt
 * @param {string} o.sentText     the prompt actually sent (full or delta)
 * @param {string} o.threadMode   'continue' | 'new' | 'current'
 * @param {boolean} o.recorded    whether the thread was stored for later continuation
 * @param {string[]} o.fixPrompts tool-call correction prompts sent after the main one
 * @param {string[]} o.replies    every webchat reply text, in order
 */
function computeUsage({ fullText = '', sentText = '', threadMode = 'current', recorded = false, fixPrompts = [], replies = [] } = {}) {
  const transcript = estimateTokens(fullText);
  const sent = estimateTokens(sentText);
  let cacheRead = 0;
  let cacheCreation = 0;
  if (threadMode === 'continue') {
    cacheRead = Math.max(0, transcript - sent);
  } else if (threadMode === 'new' && recorded) {
    cacheCreation = transcript;
  }
  const input = Math.max(0, transcript - cacheRead - cacheCreation);
  const fixTokens = fixPrompts.reduce((n, t) => n + estimateTokens(t), 0);
  const output = replies.reduce((n, t) => n + estimateTokens(t), 0);
  return {
    input_tokens: input,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
    output_tokens: output,
    transcript_tokens: transcript,
    sent_tokens: sent + fixTokens,
    fix_tokens: fixTokens,
    estimated: true
  };
}

/** OpenAI chat.completion usage object. prompt_tokens counts the whole transcript. */
function toOpenAIUsage(u) {
  const prompt = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
  return {
    prompt_tokens: prompt,
    completion_tokens: u.output_tokens,
    total_tokens: prompt + u.output_tokens,
    prompt_tokens_details: { cached_tokens: u.cache_read_input_tokens }
  };
}

/** Anthropic Messages usage object. */
function toAnthropicUsage(u) {
  return {
    input_tokens: u.input_tokens,
    cache_creation_input_tokens: u.cache_creation_input_tokens,
    cache_read_input_tokens: u.cache_read_input_tokens,
    output_tokens: u.output_tokens
  };
}

const SUM_KEYS = [
  'input_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
  'output_tokens',
  'transcript_tokens',
  'sent_tokens',
  'fix_tokens'
];

function emptyTotals() {
  const t = { requests: 0 };
  for (const k of SUM_KEYS) t[k] = 0;
  return t;
}

function addTo(totals, u) {
  totals.requests++;
  for (const k of SUM_KEYS) totals[k] += u[k] || 0;
}

/**
 * Keeps running totals (overall, per platform, per model) and appends one
 * JSON line per request to a log file. filePath null/'' disables the file.
 */
class UsageRecorder {
  constructor({ filePath = null, onError = null } = {}) {
    this.filePath = filePath || null;
    this.onError = onError;
    this.since = Date.now();
    this.totals = emptyTotals();
    this.byPlatform = {};
    this.byModel = {};
    this.writeFailed = false;
  }

  record(entry) {
    const u = entry.usage || {};
    addTo(this.totals, u);
    const platform = entry.platform || 'unknown';
    const model = entry.model || 'unknown';
    addTo((this.byPlatform[platform] = this.byPlatform[platform] || emptyTotals()), u);
    addTo((this.byModel[model] = this.byModel[model] || emptyTotals()), u);
    const line = { at: new Date(entry.at || Date.now()).toISOString(), ...entry, usage: u };
    if (this.filePath && !this.writeFailed) {
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.appendFileSync(this.filePath, `${JSON.stringify(line)}\n`);
      } catch (err) {
        // One failure disables the file so every request does not repeat it.
        this.writeFailed = true;
        if (this.onError) this.onError(err);
      }
    }
    return line;
  }

  summary() {
    return {
      estimated: true,
      since: new Date(this.since).toISOString(),
      log_file: this.filePath && !this.writeFailed ? this.filePath : null,
      totals: { ...this.totals },
      by_platform: JSON.parse(JSON.stringify(this.byPlatform)),
      by_model: JSON.parse(JSON.stringify(this.byModel))
    };
  }
}

/** Resolves BRIDGE_USAGE_LOG: unset -> defaultPath, 0/off/false/none -> disabled. */
function resolveLogPath(envValue, defaultPath) {
  if (envValue === undefined || envValue === null || envValue === '') return defaultPath;
  if (/^(0|off|false|no|none)$/i.test(String(envValue).trim())) return null;
  return path.resolve(String(envValue));
}

function formatUsageLine(u) {
  return `in=${u.input_tokens} cache_read=${u.cache_read_input_tokens} cache_write=${u.cache_creation_input_tokens} out=${u.output_tokens} sent=${u.sent_tokens} (est.)`;
}

module.exports = {
  estimateTokens,
  computeUsage,
  toOpenAIUsage,
  toAnthropicUsage,
  UsageRecorder,
  resolveLogPath,
  formatUsageLine
};
