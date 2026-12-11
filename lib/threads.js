'use strict';

/**
 * Maps stateless OpenAI requests onto stateful webchat conversations.
 *
 * A harness resends the whole history on every turn. The webchat already holds
 * everything it was sent before, so the bridge remembers, per webchat
 * conversation, which history it has seen and which reply it produced last.
 *
 * plan(messages) answers:
 *   { mode: 'continue', thread, newMessages, systemMessages, toolsChanged }
 *       the request extends a conversation the bridge holds: send only the new part
 *   { mode: 'new' }
 *       nothing matches (first turn, side request, edited or compacted history):
 *       open a fresh webchat conversation and send the full transcript
 *
 * System/developer messages are left out of the match so a system prompt that
 * changes between turns does not force a fresh conversation; a changed one is
 * resent in the delta instead.
 */

const crypto = require('crypto');
const { contentText, roleOf } = require('./prompt');
const { toolList } = require('./toolcalls');
const routing = require('./routing');

/**
 * Normalises a desired Enterprise model (variant key, display label, full
 * routing id, or { variant } object) to the thread key for it. null/empty
 * (plain gemini-enterprise, other platforms) is its own key: a conversation
 * started under a named variant is never continued under a different one,
 * or under no named variant.
 */
function normalizeDesiredModel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    const inner = value.variant || value.id || value.label || value.name || value.model || '';
    return normalizeDesiredModel(inner || null);
  }
  const token = routing.normalizeEnterpriseVariantToken(String(value));
  return token ? token : null;
}

function desiredModelOf(arg, fallback) {
  if (arg !== undefined && arg !== null && !(typeof arg === 'object' && !Object.keys(arg).length)) {
    // plan(..., { desiredModel }) and plan(..., 'neon') both land here.
    if (arg && typeof arg === 'object' && 'desiredModel' in arg) return normalizeDesiredModel(arg.desiredModel);
    return normalizeDesiredModel(arg);
  }
  return fallback !== undefined ? normalizeDesiredModel(fallback) : null;
}

function sha(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

function squash(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function canonicalArgs(raw) {
  if (typeof raw === 'string') {
    try {
      return stableStringify(JSON.parse(raw));
    } catch {
      return squash(raw);
    }
  }
  return stableStringify(raw === undefined ? {} : raw);
}

function messageText(m) {
  // Files are referenced by a short digest so the hash stays cheap and stable.
  const files = [];
  const text = contentText(m.content, (item) => {
    const raw = typeof item === 'string' ? item : JSON.stringify(item);
    files.push(sha(raw).slice(0, 12));
  });
  return squash(text) + (files.length ? ` #files:${files.join(',')}` : '');
}

function messageHash(m) {
  const role = roleOf(m);
  const parts = { r: role, c: messageText(m) };
  if (role === 'assistant' && Array.isArray(m.tool_calls)) {
    parts.t = m.tool_calls.map((c) => [c && c.id, c && c.function && c.function.name, canonicalArgs(c && c.function && c.function.arguments)]);
  }
  if (role === 'tool') parts.i = m.tool_call_id || m.name || '';
  return sha(JSON.stringify(parts));
}

function toolsKey(tools) {
  const list = toolList(tools);
  if (!list.length) return '';
  return sha(stableStringify(list));
}

function isSystem(m) {
  return roleOf(m) === 'system';
}

function systemKey(messages) {
  return sha(messages.filter(isSystem).map(messageText).join('\n---\n'));
}

function replyMatches(reply, m) {
  if (!reply || !m || roleOf(m) !== 'assistant') return false;
  if (reply.ids.length) {
    const ids = Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => c && c.id) : [];
    return ids.some((id) => reply.ids.includes(id));
  }
  const text = squash(contentText(m.content));
  if (text === reply.text) return true;
  // Some harnesses trim or reformat the echoed reply; accept a clear overlap.
  const head = (s) => s.slice(0, 200);
  return text.length > 20 && reply.text.length > 20 && (text.includes(head(reply.text)) || reply.text.includes(head(text)));
}

class ThreadStore {
  constructor({ max = 50, platform = null } = {}) {
    this.max = max;
    // Conversations are per platform (one webchat tab answers one platform):
    // a store may be dedicated to a platform, or plan()/record() may be told
    // the platform per call. Omitting it keeps the legacy single-platform use.
    this.platform = platform || null;
    this.threads = [];
    this.lastThreadId = null;
    this.seq = 0;
  }

  plan(messages, tools, platform, desiredModel) {
    // A 4th argument may be a variant string ('neon') or { desiredModel }.
    // A platform argument shaped like { desiredModel } is accepted too.
    let wantedDesired = null;
    if (platform && typeof platform === 'object') {
      wantedDesired = desiredModelOf(platform, null);
      platform = platform.platform || null;
    } else {
      wantedDesired = desiredModel === undefined ? null : desiredModelOf(desiredModel, null);
    }
    const wantedPlatform = platform || this.platform || null;
    const all = Array.isArray(messages) ? messages.filter(Boolean) : [];
    const convo = all.filter((m) => !isSystem(m));
    const hashes = convo.map(messageHash);
    const tKey = toolsKey(tools);
    const sKey = systemKey(all);

    // Newest first: a harness usually continues the conversation it touched last.
    const ordered = [...this.threads].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const thread of ordered) {
      // Never continue a conversation that lives on another platform's tab.
      if (wantedPlatform && thread.platform && thread.platform !== wantedPlatform) continue;
      // Never continue a conversation answered under a different desired
      // Enterprise model: switching model id starts a fresh webchat chat.
      if (normalizeDesiredModel(thread.desiredModel || null) !== wantedDesired) continue;
      const k = thread.prefix.length;
      if (convo.length <= k) continue;
      if (!replyMatches(thread.reply, convo[k])) continue;
      let same = true;
      for (let i = 0; i < k; i++) {
        if (hashes[i] !== thread.prefix[i]) {
          same = false;
          break;
        }
      }
      if (!same) continue;
      if (!thread.url && thread.id !== this.lastThreadId) continue;

      return {
        mode: 'continue',
        thread,
        platform: wantedPlatform,
        desiredModel: wantedDesired,
        newMessages: convo.slice(k + 1),
        systemMessages: sKey !== thread.systemKey ? all.filter(isSystem) : [],
        toolsChanged: tKey !== thread.toolsKey,
        keys: { hashes, tKey, sKey, desiredModel: wantedDesired }
      };
    }
    return { mode: 'new', platform: wantedPlatform, desiredModel: wantedDesired, keys: { hashes, tKey, sKey, desiredModel: wantedDesired } };
  }

  /** Stores what the webchat holds after answering `plan`'s request. */
  record(plan, { url, reply, platform, desiredModel } = {}) {
    let thread = plan.mode === 'continue' ? plan.thread : null;
    if (!thread) {
      thread = { id: `thread-${++this.seq}`, createdAt: Date.now() };
      this.threads.push(thread);
    }
    thread.platform = platform || thread.platform || plan.platform || this.platform || null;
    thread.desiredModel =
      desiredModel !== undefined
        ? normalizeDesiredModel(desiredModel)
        : plan.desiredModel !== undefined
          ? normalizeDesiredModel(plan.desiredModel)
          : plan.keys && plan.keys.desiredModel !== undefined
            ? normalizeDesiredModel(plan.keys.desiredModel)
            : normalizeDesiredModel(thread.desiredModel || null);
    thread.prefix = plan.keys.hashes;
    thread.toolsKey = plan.keys.tKey;
    thread.systemKey = plan.keys.sKey;
    thread.reply = { ids: reply.ids || [], text: squash(reply.text) };
    if (url) thread.url = url;
    thread.updatedAt = Date.now();
    thread.turns = (thread.turns || 0) + 1;
    this.lastThreadId = thread.id;

    if (this.threads.length > this.max) {
      this.threads.sort((a, b) => b.updatedAt - a.updatedAt);
      this.threads.length = this.max;
    }
    return thread;
  }

  summary() {
    return this.threads
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t) => ({
        id: t.id,
        platform: t.platform || this.platform || null,
        desiredModel: normalizeDesiredModel(t.desiredModel || null),
        url: t.url || null,
        turns: t.turns || 0,
        updatedAt: t.updatedAt
      }));
  }
}

module.exports = { ThreadStore, messageHash, toolsKey, stableStringify, normalizeDesiredModel };
