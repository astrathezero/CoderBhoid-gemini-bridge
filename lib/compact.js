'use strict';

/**
 * Compacting oversized transcripts for webchat size limits.
 *
 * Gemini Enterprise rejects a turn whose webchat conversation has grown
 * past its maximum context size (400 FAILED_PRECONDITION
 * (PROMPT_TOO_LARGE)). compactMessages() shrinks a transcript to a
 * character budget by trimming old tool results, dropping the oldest
 * middle messages (with a note saying what was left out), and finally
 * trimming every remaining tool result. It is pure: the input array and
 * its message objects are never mutated.
 */

const { contentText, roleOf } = require('./prompt');
const { isQuotaMessage } = require('./redact');

const PROMPT_TOO_LARGE_MESSAGE =
  'Prompt is too long: Gemini Enterprise rejected it (PROMPT_TOO_LARGE) because the conversation exceeds the webchat maximum context length, even after the bridge retried in a new thread with a compacted transcript. Compact or shorten the conversation and try again.';

const DEFAULT_MAX_CHARS = 480000;
const DEFAULT_COMPACT_CHARS = 240000;
const DEFAULT_TOOL_RESULT_CHARS = 20000;

function parseLimit(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (!text) return fallback;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * Size limits for proactive compaction, read fresh from `env` each call.
 * BRIDGE_MAX_CONTEXT_CHARS=0 disables the proactive cap.
 */
function contextLimits(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  return {
    maxChars: parseLimit(source.BRIDGE_MAX_CONTEXT_CHARS, DEFAULT_MAX_CHARS),
    compactChars: parseLimit(source.BRIDGE_COMPACT_CHARS, DEFAULT_COMPACT_CHARS),
    toolResultChars: parseLimit(source.BRIDGE_COMPACT_TOOL_RESULT_CHARS, DEFAULT_TOOL_RESULT_CHARS)
  };
}

function messageSize(m) {
  if (!m || typeof m !== 'object') return 40;
  let size = contentText(m.content).length + 40;
  if (m.tool_calls) {
    try {
      size += JSON.stringify(m.tool_calls).length || 0;
    } catch {}
  }
  return size;
}

function totalChars(messages) {
  return messages.reduce((sum, m) => sum + messageSize(m), 0);
}

/** Keeps the first 2/3 and last 1/3 of `allowance`, with a trimmed marker between. */
function trimmedToolText(text, allowance) {
  const kept = Math.max(0, Math.floor(Number(allowance) || 0));
  const headLen = Math.floor((kept * 2) / 3);
  const tailLen = kept - headLen;
  const removed = text.length - kept;
  const marker = `\n…[gemini-bridge trimmed ${removed} chars to fit the webchat size limit]…\n`;
  return text.slice(0, headLen) + marker + (tailLen > 0 ? text.slice(text.length - tailLen) : '');
}

function noteText(count) {
  return `[gemini-bridge: ${count} earlier messages were left out to fit the webchat size limit. Re-read files or re-run commands if you need what they contained.]`;
}

/**
 * Shrinks `messages` to about `budgetChars` estimated chars (see
 * messageSize). Returns { messages, dropped, trimmed, chars } where
 * dropped is the number of messages left out (the note says the same
 * number), trimmed is the number of tool messages trimmed, and chars
 * is the final estimated size.
 */
function compactMessages(messages, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const fallback = contextLimits();
  const budgetChars =
    opts.budgetChars !== undefined && opts.budgetChars !== null && !Number.isNaN(Number(opts.budgetChars))
      ? Number(opts.budgetChars)
      : fallback.compactChars;
  const toolResultChars =
    opts.toolResultChars !== undefined && opts.toolResultChars !== null && !Number.isNaN(Number(opts.toolResultChars))
      ? Number(opts.toolResultChars)
      : fallback.toolResultChars;

  const work = Array.isArray(messages) ? messages.slice() : [];
  let chars = totalChars(work);
  if (chars <= budgetChars) {
    return { messages: work, dropped: 0, trimmed: 0, chars };
  }

  const trimmedFrom = new Set();
  const trimAt = (list, idx, allowance) => {
    const m = list[idx];
    const text = contentText(m.content);
    if (text.length <= allowance) return false;
    list[idx] = { ...m, content: trimmedToolText(text, allowance) };
    return true;
  };

  // a. Trim old tool results (those before the last assistant message).
  let lastAssistantIdx = -1;
  work.forEach((m, i) => {
    if (roleOf(m) === 'assistant') lastAssistantIdx = i;
  });
  for (let i = 0; i < lastAssistantIdx; i++) {
    if (roleOf(work[i]) !== 'tool') continue;
    if (trimAt(work, i, toolResultChars)) trimmedFrom.add(i);
  }
  chars = totalChars(work);
  if (chars <= budgetChars) {
    return { messages: work, dropped: 0, trimmed: trimmedFrom.size, chars };
  }

  // b. Drop whole messages oldest-first, starting right after the first
  // non-system user message. System messages, that first user message
  // and the last 2 non-system messages are never dropped.
  const anchorIdx = work.findIndex((m) => roleOf(m) === 'user');
  const last2NonSystem = new Set();
  for (let i = work.length - 1; i >= 0 && last2NonSystem.size < 2; i--) {
    if (roleOf(work[i]) !== 'system') last2NonSystem.add(i);
  }
  const droppedIdx = new Set();
  let dropped = 0;
  let remainingChars = chars;
  const noteSizeFor = (n) => noteText(n).length + 40;
  const startIdx = anchorIdx >= 0 ? anchorIdx + 1 : 0;
  for (let i = startIdx; i < work.length; i++) {
    if (dropped > 0 && remainingChars + noteSizeFor(dropped) <= budgetChars) break;
    if (roleOf(work[i]) === 'system') continue;
    if (i === anchorIdx || last2NonSystem.has(i)) continue;
    droppedIdx.add(i);
    dropped++;
    remainingChars -= messageSize(work[i]);
  }

  // A tool result whose assistant call was dropped would now lead the
  // kept tail: drop it too (unless it is within the last 2 messages).
  for (;;) {
    const kept = work.map((_, i) => i).filter((i) => !droppedIdx.has(i));
    const anchorPos = anchorIdx >= 0 ? kept.indexOf(anchorIdx) : -1;
    let firstPos = -1;
    for (let p = anchorPos + 1; p < kept.length; p++) {
      if (roleOf(work[kept[p]]) !== 'system') {
        firstPos = p;
        break;
      }
    }
    if (firstPos === -1) break;
    const idx = kept[firstPos];
    if (roleOf(work[idx]) !== 'tool') break;
    if (last2NonSystem.has(idx)) break;
    droppedIdx.add(idx);
    dropped++;
    remainingChars -= messageSize(work[idx]);
  }

  const keptIdx = work.map((_, i) => i).filter((i) => !droppedIdx.has(i));
  const resultMessages = keptIdx.map((i) => work[i]);
  const resultOrigIdx = keptIdx.slice();
  if (dropped > 0) {
    const insertPos = anchorIdx >= 0 ? keptIdx.indexOf(anchorIdx) + 1 : 0;
    resultMessages.splice(insertPos, 0, { role: 'user', content: noteText(dropped) });
    resultOrigIdx.splice(insertPos, 0, -1);
    remainingChars += noteSizeFor(dropped);
  }
  chars = remainingChars;
  if (chars <= budgetChars) {
    return { messages: resultMessages, dropped, trimmed: trimmedFrom.size, chars };
  }

  // c. Still over budget: trim every remaining tool message to an equal
  // share of what is left for tool results (at least 2000 chars each).
  const toolPositions = [];
  resultMessages.forEach((m, i) => {
    if (roleOf(m) === 'tool') toolPositions.push(i);
  });
  if (toolPositions.length) {
    const toolPosSet = new Set(toolPositions);
    const nonToolChars = resultMessages.reduce(
      (sum, m, i) => (toolPosSet.has(i) ? sum : sum + messageSize(m)),
      0
    );
    const remainingBudget = budgetChars - nonToolChars;
    const allowance = Math.max(2000, Math.floor(remainingBudget / toolPositions.length));
    for (const pos of toolPositions) {
      if (trimAt(resultMessages, pos, allowance)) {
        const orig = resultOrigIdx[pos];
        if (orig >= 0) trimmedFrom.add(orig);
      }
    }
    chars = totalChars(resultMessages);
  }

  return { messages: resultMessages, dropped, trimmed: trimmedFrom.size, chars };
}

const PROMPT_TOO_LARGE_RE =
  /prompt_too_large|prompt is too long|prompt too large|request is too large|context length|ขนาดเกินขีดจำกัด/i;
const PROMPT_TOO_LARGE_STRONG_RE = /prompt_too_large|ขนาดเกินขีดจำกัด/i;

/**
 * True when a webchat error says the prompt/conversation is too large
 * (Gemini Enterprise PROMPT_TOO_LARGE). Quota texts (see isQuotaMessage
 * in lib/redact.js) are not prompt-too-large errors.
 */
function isPromptTooLargeMessage(text) {
  if (typeof text !== 'string' || !text) return false;
  if (PROMPT_TOO_LARGE_STRONG_RE.test(text)) return true;
  if (isQuotaMessage(text)) return false;
  return PROMPT_TOO_LARGE_RE.test(text);
}

module.exports = {
  contextLimits,
  compactMessages,
  isPromptTooLargeMessage,
  PROMPT_TOO_LARGE_MESSAGE
};
