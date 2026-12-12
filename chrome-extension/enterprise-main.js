/**
 * Gemini Bridge - Gemini Enterprise page-data reader (MAIN world).
 *
 * Runs in the page's main world (see manifest.json), where it can see the
 * JavaScript properties the page itself set on its elements - notably
 * `ucs-summary.answer` ({ state, isPartial, hasError, segments, requestId })
 * and `ucs-response-markdown.markdown`. An isolated-world content script
 * cannot read those properties, and the rendered DOM lags behind them:
 * `ucs-text-streamer` reveals the answer with an animation that barely
 * runs in hidden tabs, so DOM text can be a truncated answer while the
 * page data already holds the complete, finished one.
 *
 * Protocol (window CustomEvents, plain JSON details only):
 *   probe    'gemini-bridge:enterprise-main:probe'
 *   ready    'gemini-bridge:enterprise-main:ready'
 *            detail: { channelId }
 *   request  'gemini-bridge:enterprise-main:getLatestAnswer'
 *            detail: { channelId, requestId, action: 'getLatestAnswer' }
 *   response 'gemini-bridge:enterprise-main:latestAnswer'
 *            detail: { channelId, requestId, found, turnId, state,
 *                      isPartial, hasError, hasAnswerData, text,
 *                      summaryCount, turnIds, summaryIds, summaryId,
 *                      answerSkippedReasons, banned, usageLimit }
 *            turnIds/summaryIds list every summary's identity in
 *            document order (semantic turn/request id, and a stable
 *            per-element stamp), so the content script can tell an
 *            answer that already existed before submit from a new one.
 *
 * The channel id is generated here, per page load, and handed over on
 * first contact (the probe / ready handshake, which also covers either
 * script loading first). Requests without the current channel id are
 * ignored. This script never touches cookies, tokens or the network.
 */

(() => {
  'use strict';

  const READY_EVENT = 'gemini-bridge:enterprise-main:ready';
  const PROBE_EVENT = 'gemini-bridge:enterprise-main:probe';
  const REQUEST_EVENT = 'gemini-bridge:enterprise-main:getLatestAnswer';
  const RESPONSE_EVENT = 'gemini-bridge:enterprise-main:latestAnswer';

  try {
    if (typeof window === 'undefined' || !window) return;
    if (window.__geminiBridgeEnterpriseMain) return;
    window.__geminiBridgeEnterpriseMain = true;
  } catch {
    return;
  }

  function generateChannelId() {
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch {}
    try {
      const rand = (n) => Math.floor(Math.random() * n).toString(16);
      return `gb-${Date.now().toString(16)}-${rand(0xffffffff)}${rand(0xffffffff)}`;
    } catch {
      return 'gb-unknown';
    }
  }

  const channelId = generateChannelId();

  // Stable per-element stamps for ucs-summary nodes. WeakMap-keyed, so a
  // stamp survives exactly as long as its element does: the same summary
  // node keeps its stamp across calls, while a summary node created later
  // (a genuinely new turn, even at the same document index) gets a fresh
  // one. The content script snapshots these stamps right before send and
  // refuses any answer whose stamp/turnId was already present then.
  const summaryStamps = typeof WeakMap === 'function' ? new WeakMap() : null;
  let summaryStampSeq = 0;
  function stampForSummary(el) {
    try {
      const next = () => `sum-${channelId}-${++summaryStampSeq}`;
      if (summaryStamps) {
        let stamp = summaryStamps.get(el);
        if (!stamp) {
          stamp = next();
          summaryStamps.set(el, stamp);
        }
        return stamp;
      }
      if (!el.__geminiBridgeSummaryStamp) el.__geminiBridgeSummaryStamp = next();
      return el.__geminiBridgeSummaryStamp;
    } catch {
      return null;
    }
  }

  function dispatchEvent(type, detail) {
    try {
      if (!window || typeof window.dispatchEvent !== 'function') return false;
      let event;
      if (typeof CustomEvent === 'function') {
        event = new CustomEvent(type, { detail });
      } else if (typeof Event === 'function') {
        event = new Event(type);
        event.detail = detail;
      } else {
        return false;
      }
      window.dispatchEvent(event);
      return true;
    } catch {
      return false;
    }
  }

  function announceReady() {
    dispatchEvent(READY_EVENT, { channelId, source: 'gemini-bridge-enterprise-main' });
  }

  // --- Shadow-DOM walking (same shape as content.js) ---

  function getSearchRoots(root) {
    const start = root || document;
    const roots = [];
    const queue = [start];
    while (queue.length > 0) {
      const scope = queue.shift();
      if (!scope || typeof scope.querySelectorAll !== 'function') continue;
      roots.push(scope);
      const walkerRoot = scope === document ? document.documentElement || document : scope;
      if (!walkerRoot || typeof walkerRoot.querySelectorAll !== 'function') continue;
      let elements;
      try {
        elements = walkerRoot.querySelectorAll('*');
      } catch {
        continue;
      }
      for (let i = 0; i < elements.length; i++) {
        if (elements[i].shadowRoot) queue.push(elements[i].shadowRoot);
      }
    }
    return roots;
  }

  function queryAllDeep(selector, root) {
    const results = [];
    const seen = new Set();
    for (const scope of getSearchRoots(root || document)) {
      try {
        for (const el of scope.querySelectorAll(selector)) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
        }
      } catch {}
    }
    return results;
  }

  function deepParent(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const pn = el.parentNode;
    if (pn && pn.nodeType === 1) return pn;
    if (pn && pn.host) return pn.host;
    try {
      const rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
      if (rootNode && rootNode.host) return rootNode.host;
    } catch {}
    return null;
  }

  function isInQuestionBlock(el) {
    let cur = el;
    for (let depth = 0; cur && depth < 12; depth++) {
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if ((' ' + cls + ' ').includes(' question-block ')) return true;
      try {
        if (cur.classList && typeof cur.classList.contains === 'function' && cur.classList.contains('question-block')) return true;
      } catch {}
      cur = deepParent(cur);
    }
    return false;
  }

  function isDescendantOf(el, ancestor) {
    let cur = deepParent(el);
    for (let depth = 0; cur && depth < 16; depth++) {
      if (cur === ancestor) return true;
      cur = deepParent(cur);
    }
    return false;
  }

  // Fallback text: the raw `markdown` property of each
  // ucs-response-markdown inside the summary, in document order.
  function markdownFallbackText(summary) {
    try {
      const scope = summary.shadowRoot || summary;
      const parts = queryAllDeep('ucs-response-markdown', scope).filter((el) => !isInQuestionBlock(el));
      const topLevel = parts.filter((el) => !parts.some((other) => other !== el && isDescendantOf(el, other)));
      const texts = [];
      for (const el of topLevel) {
        let md = null;
        try {
          md = el.markdown;
        } catch {}
        if (typeof md === 'string') texts.push(md);
      }
      return texts.join('\n\n');
    } catch {
      return '';
    }
  }

  // Gemini Enterprise answer data carries internal [[name:...]] markers
  // (e.g. [[section:...]] headings the page renders as section headers,
  // citations) that must not reach the harness as text. Strip them
  // outside fenced code blocks only: fence contents such as tool_call
  // JSON must stay byte-exact. Marker-only lines are dropped, runs of
  // blank lines outside fences collapse to one blank line, and the
  // result is trimmed.
  function stripEnterpriseInternalMarkers(text) {
    const markerRe = /\[\[[A-Za-z0-9_][A-Za-z0-9_.\-/]*(?::[^\]\n]*?)?\]\]/;
    const markerWithSpacesRe = /[ \t]*\[\[[A-Za-z0-9_][A-Za-z0-9_.\-/]*(?::[^\]\n]*?)?\]\][ \t]*/g;
    const fenceRe = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
    let fence = null;
    const out = [];
    let blankRun = 0;
    for (const rawLine of String(text || '').split('\n')) {
      const fenceMatch = rawLine.match(fenceRe);
      if (fence) {
        out.push(rawLine);
        blankRun = 0;
        if (
          fenceMatch &&
          fenceMatch[1].charAt(0) === fence.char &&
          fenceMatch[1].length >= fence.length &&
          fenceMatch[2].trim() === ''
        ) {
          fence = null;
        }
        continue;
      }
      if (fenceMatch) {
        fence = { char: fenceMatch[1].charAt(0), length: fenceMatch[1].length };
        out.push(rawLine);
        blankRun = 0;
        continue;
      }
      const hadMarker = markerRe.test(rawLine);
      const cleaned = rawLine.replace(markerWithSpacesRe, (match, offset, whole) => {
        const before = offset > 0 ? whole.charAt(offset - 1) : '';
        const afterIndex = offset + match.length;
        const after = afterIndex < whole.length ? whole.charAt(afterIndex) : '';
        if (before && !/\s/.test(before) && after && !/\s/.test(after) && /[ \t]/.test(match)) return ' ';
        return '';
      });
      if (!cleaned.trim()) {
        if (hadMarker) continue;
        blankRun++;
        if (blankRun > 1) continue;
        out.push('');
        continue;
      }
      blankRun = 0;
      out.push(cleaned);
    }
    return out.join('\n').trim();
  }

  function segmentText(segments) {
    const texts = [];
    for (const seg of segments) {
      if (typeof seg === 'string') texts.push(seg);
      else if (seg && typeof seg.text === 'string') texts.push(seg.text);
    }
    return texts.join('\n\n');
  }

  function stringOrNull(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return null;
  }

  function summaryTurnId(el) {
    try {
      const current = stringOrNull(el.currentTurnId);
      if (current !== null) return current;
    } catch {}
    try {
      const answer = el.answer;
      if (answer && typeof answer === 'object') {
        return stringOrNull(answer.turnId) || stringOrNull(answer.requestId) || stringOrNull(answer.id);
      }
    } catch {}
    return null;
  }

  // Enterprise policy refusal: the summary's answer object carries
  // `answerSkippedReasons: ["CUSTOMER_POLICY_VIOLATION"]` (no state,
  // no segments) and the summary's shadow tree holds a
  // `ucs-banned-answer` element. Surface both so the content script can
  // finish the request at once instead of waiting out the generation
  // timeout on an answer that will never arrive.
  function bannedAnswerInfo(summary, answer) {
    let banned = false;
    try {
      const scope = (summary && summary.shadowRoot) || summary;
      banned = queryAllDeep('ucs-banned-answer', scope).length > 0;
    } catch {}
    const reasons = [];
    try {
      if (answer && Array.isArray(answer.answerSkippedReasons)) {
        for (const reason of answer.answerSkippedReasons) {
          if (typeof reason === 'string' && reason) reasons.push(reason);
        }
      }
    } catch {}
    return { banned, reasons };
  }

  // Enterprise daily quota exhausted: the latest summary carries a
  // `ucs-usage-limit-card` whose shadow tree holds `.title` / `.body`
  // text (localized). The answer then fails with state=FAILED, so the
  // title/body are surfaced separately for the content script to finish
  // as `quota_exceeded` instead of the generic FAILED error.
  function usageLimitInfo(summary) {
    try {
      const scope = (summary && summary.shadowRoot) || summary;
      if (!scope) return null;
      const cards = queryAllDeep('ucs-usage-limit-card', scope);
      if (!cards.length) return null;
      const card = cards[0];
      let title = '';
      let body = '';
      try {
        const root = card.shadowRoot;
        if (root && typeof root.querySelector === 'function') {
          const titleEl = root.querySelector('.title');
          const bodyEl = root.querySelector('.body');
          title = titleEl ? String(titleEl.textContent || '').trim() : '';
          body = bodyEl ? String(bodyEl.textContent || '').trim() : '';
        }
      } catch {}
      // Fall back to the card's own text when the shadow tree exposing
      // .title/.body is not readable (or is absent entirely).
      if (!title && !body) {
        try {
          body = String(card.textContent || '').trim();
        } catch {}
      }
      return { title, body };
    } catch {
      return null;
    }
  }

  function getLatestAnswer() {
    const empty = {
      found: false,
      turnId: null,
      state: null,
      isPartial: false,
      hasError: false,
      hasAnswerData: false,
      text: '',
      summaryCount: 0,
      turnIds: [],
      summaryIds: [],
      summaryId: null,
      answerSkippedReasons: [],
      banned: false,
      usageLimit: null
    };
    try {
      const summaries = queryAllDeep('ucs-summary').filter((el) => !isInQuestionBlock(el));
      if (summaries.length === 0) return empty;
      const last = summaries[summaries.length - 1];

      let answer = null;
      try {
        answer = last.answer;
      } catch {}
      const hasAnswerData = Boolean(answer && typeof answer === 'object');

      let turnId = null;
      try {
        turnId = stringOrNull(last.currentTurnId);
      } catch {}
      if (turnId === null && hasAnswerData) {
        turnId = stringOrNull(answer.turnId) || stringOrNull(answer.requestId) || stringOrNull(answer.id);
      }

      let text = '';
      if (hasAnswerData && Array.isArray(answer.segments)) {
        text = segmentText(answer.segments);
      }
      if (!text) {
        text = markdownFallbackText(last);
      }
      text = stripEnterpriseInternalMarkers(text);

      const turnIds = summaries.map((el) => summaryTurnId(el));
      const summaryIds = summaries.map((el) => stampForSummary(el));
      const policyBlock = bannedAnswerInfo(last, hasAnswerData ? answer : null);

      return {
        found: true,
        turnId,
        state: hasAnswerData ? stringOrNull(answer.state) : null,
        isPartial: hasAnswerData ? Boolean(answer.isPartial) : false,
        hasError: hasAnswerData ? Boolean(answer.hasError) : false,
        hasAnswerData,
        text: typeof text === 'string' ? text : '',
        summaryCount: summaries.length,
        turnIds,
        summaryIds,
        summaryId: summaryIds.length ? summaryIds[summaryIds.length - 1] : null,
        answerSkippedReasons: policyBlock.reasons,
        banned: policyBlock.banned,
        usageLimit: usageLimitInfo(last)
      };
    } catch {
      return empty;
    }
  }

  function onProbe() {
    announceReady();
  }

  function onRequest(event) {
    try {
      const detail = event && event.detail ? event.detail : null;
      if (!detail || typeof detail !== 'object') return;
      // Ignore anything without this page's channel id.
      if (detail.channelId !== channelId) return;
      if (typeof detail.requestId !== 'string' || !detail.requestId) return;
      let payload;
      try {
        payload = getLatestAnswer();
      } catch {
        payload = {
          found: false,
          turnId: null,
          state: null,
          isPartial: false,
          hasError: false,
          hasAnswerData: false,
          text: '',
          summaryCount: 0,
          turnIds: [],
          summaryIds: [],
          summaryId: null,
          answerSkippedReasons: [],
          banned: false,
          usageLimit: null
        };
      }
      dispatchEvent(RESPONSE_EVENT, {
        channelId,
        requestId: detail.requestId,
        found: Boolean(payload.found),
        turnId: payload.turnId === undefined ? null : payload.turnId,
        state: payload.state === undefined ? null : payload.state,
        isPartial: Boolean(payload.isPartial),
        hasError: Boolean(payload.hasError),
        hasAnswerData: Boolean(payload.hasAnswerData),
        text: typeof payload.text === 'string' ? payload.text : '',
        summaryCount: typeof payload.summaryCount === 'number' ? payload.summaryCount : 0,
        turnIds: Array.isArray(payload.turnIds) ? payload.turnIds : [],
        summaryIds: Array.isArray(payload.summaryIds) ? payload.summaryIds : [],
        summaryId: payload.summaryId === undefined ? null : payload.summaryId,
        answerSkippedReasons: Array.isArray(payload.answerSkippedReasons)
          ? payload.answerSkippedReasons.filter((v) => typeof v === 'string' && v)
          : [],
        banned: Boolean(payload.banned),
        usageLimit:
          payload.usageLimit &&
          typeof payload.usageLimit === 'object' &&
          typeof payload.usageLimit.title === 'string' &&
          typeof payload.usageLimit.body === 'string'
            ? { title: payload.usageLimit.title, body: payload.usageLimit.body }
            : null
      });
    } catch {}
  }

  try {
    if (typeof window.addEventListener === 'function') {
      window.addEventListener(PROBE_EVENT, onProbe);
      window.addEventListener(REQUEST_EVENT, onRequest);
    }
  } catch {}

  announceReady();
})();
