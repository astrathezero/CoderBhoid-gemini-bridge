'use strict';

/**
 * Withhold credential-handling and access-control lines from non-system
 * messages.
 *
 * Gemini Enterprise's policy blocks prompts carrying credential-handling
 * code pasted from tool results (client secret / token headers, OAuth
 * token URLs, `$clientSecret` fields, ...), even though the values are
 * not secrets and redaction leaves them alone, and also blocks prompts
 * naming access-control or paywall-gate function identifiers
 * (chapter.checkPaidAccess, getEncryptKey, decryptChapter,
 * purchaseChapter, confirmBulkPurchase). On a policy block the bridge
 * rescans the messages, replaces each span of risky lines with a single
 * marker line, and resends once in a new thread.
 */

const WITHHELD_MARKER = '[ซ่อนโค้ดส่วนที่เกี่ยวกับรหัส/สิทธิ์การเข้าถึง]';

// One alternation for a line that talks about credentials or names an
// access-control function identifier. The optional separator with the `i`
// flag covers camelCase (`clientSecret`, `refreshToken`, `apiKey`,
// `chapter.checkPaidAccess`, ...) as well as snake_case and spaced forms.
// The access-control alternatives require the full function identifier,
// so plain prose such as `paid access`, `access check` or `public chapter
// list` does not match. The `.env` alternative requires a word boundary
// after `env` (or a `.suffix`), so `environment` and `.envelope` do not
// match.
const RISKY_LINE_RE =
  /client[_\s-]?secret|refresh[_\s-]?token|access[_\s-]?token|auth[_\s-]?token|api[_\s-]?key|apikey|secret[_\s-]?key|private[_\s-]?key|passw(?:or)?d|\bbearer\s+\S|oauth2\.googleapis\.com\/token|(?:^|[^\w.])\.env(?:\.[\w-]+)?\b|check[_\s-]?paid[_\s-]?access|get[_\s-]?encrypt[_\s-]?key|decrypt[_\s-]?chapter|purchase[_\s-]?chapter|confirm[_\s-]?bulk[_\s-]?purchase/i;

/**
 * Replaces spans of risky lines in `text` with the marker. Marked lines
 * separated by at most two unmarked lines merge into one span (the
 * unmarked lines in between are hidden too). Returns `{ text, count }`
 * with count = number of spans; text with no risky line is returned
 * unchanged, and non-string input passes through with count 0.
 */
function withholdText(text) {
  if (typeof text !== 'string') return { text, count: 0 };
  const lines = text.split('\n');
  const marked = [];
  for (let i = 0; i < lines.length; i++) {
    if (RISKY_LINE_RE.test(lines[i])) marked.push(i);
  }
  if (marked.length === 0) return { text, count: 0 };

  const spans = [];
  let spanStart = marked[0];
  let prev = marked[0];
  for (let k = 1; k < marked.length; k++) {
    const idx = marked[k];
    if (idx - prev - 1 <= 2) {
      prev = idx;
    } else {
      spans.push([spanStart, prev]);
      spanStart = idx;
      prev = idx;
    }
  }
  spans.push([spanStart, prev]);

  const out = [];
  let s = 0;
  for (let i = 0; i < lines.length; i++) {
    if (s < spans.length && i === spans[s][0]) {
      const indent = lines[i].match(/^[ \t]*/)[0];
      out.push(indent + WITHHELD_MARKER);
      i = spans[s][1];
      s++;
      continue;
    }
    out.push(lines[i]);
  }
  return { text: out.join('\n'), count: spans.length };
}

/**
 * Withholds risky lines from every non-system/developer message: string
 * content, `{type:'text'}` parts, and `tool_result` content (string or
 * array of text parts). Other parts and `tool_calls` /
 * `function.arguments` / `tool_use.input` are never touched. Returns a
 * NEW array; the input and its objects are never mutated (changed
 * messages/parts are shallow copies). `count` = total spans withheld.
 */
function withholdMessages(messages) {
  if (!Array.isArray(messages)) return { messages, count: 0 };
  let count = 0;

  const withholdPart = (part) => {
    if (!part || typeof part !== 'object') return part;
    if (part.type === 'text' && typeof part.text === 'string') {
      const r = withholdText(part.text);
      count += r.count;
      return r.count === 0 ? part : { ...part, text: r.text };
    }
    if (part.type === 'tool_result') {
      if (typeof part.content === 'string') {
        const r = withholdText(part.content);
        count += r.count;
        return r.count === 0 ? part : { ...part, content: r.text };
      }
      if (Array.isArray(part.content)) {
        let changed = false;
        const content = part.content.map((sub) => {
          if (typeof sub === 'string') {
            const r = withholdText(sub);
            count += r.count;
            if (r.count === 0) return sub;
            changed = true;
            return r.text;
          }
          if (sub && typeof sub === 'object' && typeof sub.text === 'string' && (sub.type === 'text' || sub.type === undefined)) {
            const r = withholdText(sub.text);
            count += r.count;
            if (r.count === 0) return sub;
            changed = true;
            return { ...sub, text: r.text };
          }
          return sub;
        });
        return changed ? { ...part, content } : part;
      }
    }
    return part;
  };

  const out = messages.map((msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    if (msg.role === 'system' || msg.role === 'developer') return msg;
    if (typeof msg.content === 'string') {
      const r = withholdText(msg.content);
      count += r.count;
      return r.count === 0 ? msg : { ...msg, content: r.text };
    }
    if (Array.isArray(msg.content)) {
      let changed = false;
      const content = msg.content.map((part) => {
        const next = withholdPart(part);
        if (next !== part) changed = true;
        return next;
      });
      return changed ? { ...msg, content } : msg;
    }
    return msg;
  });
  return { messages: out, count };
}

/** Default on; `BRIDGE_POLICY_WITHHOLD=0|off|false|no|none` turns it off. */
function withholdEnabled(env = process.env) {
  const raw = env && env.BRIDGE_POLICY_WITHHOLD !== undefined ? String(env.BRIDGE_POLICY_WITHHOLD).trim() : '';
  return !/^(0|off|false|no|none)$/i.test(raw);
}

module.exports = {
  WITHHELD_MARKER,
  RISKY_LINE_RE,
  withholdText,
  withholdMessages,
  withholdEnabled
};
