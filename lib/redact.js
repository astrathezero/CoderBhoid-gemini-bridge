'use strict';

/**
 * Secret redaction for text headed to a webchat.
 *
 * redactSecrets(text) -> { text, count }
 *
 * The VALUE of a sensitive key (password, token, api key, authorization,
 * ...) — in JSON, env, YAML or bare `key: value` / `key=value` form — is
 * replaced with [REDACTED], keeping the key and the surrounding structure.
 * Well-known token shapes (JWTs, cloud/provider API keys, PEM private key
 * blocks, Bearer tokens, credentials in URLs, ...) are replaced wherever
 * they appear. Placeholders such as `<token>`, `${VAR}`, `...` and empty
 * values are left alone, so documentation and templates survive intact.
 */

const REDACTED = '[REDACTED]';

// Key fragments (compared against the key with case and [_-] removed, so
// `api_key`, `API-KEY` and `apiKey` all match) that mark a value as secret.
const SENSITIVE_KEY_PARTS = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'apikey',
  'accesskey',
  'clientsecret',
  'privatekey',
  'authorization',
  'bearer',
  'cookie',
  'session'
];

function normalizeKey(key) {
  return String(key === undefined || key === null ? '' : key)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key) {
  const normalized = normalizeKey(key);
  if (!normalized) return false;
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

function stripOuterQuotes(value) {
  const t = String(value === undefined || value === null ? '' : value).trim();
  if (t.length >= 2) {
    const first = t[0];
    const last = t[t.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return t.slice(1, -1);
    }
  }
  return t;
}

/** True for values that carry no real secret: empty, `<...>`, `${...}`, `...`, masks, already redacted. */
function isPlaceholderValue(raw) {
  if (raw === undefined || raw === null) return true;
  let t = stripOuterQuotes(raw).trim();
  if (!t) return true;
  if (t === REDACTED || t === '[REDACTED') return true;
  if (/^(?:bearer|basic)\s+\[REDACTED\]$/i.test(t)) return true;
  // `Bearer <token>`, `Bearer ${TOKEN}`, `Bearer ...` and friends.
  if (/^(?:bearer|basic)\s+(<[^<>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|\.\.\.|\$[A-Za-z_][A-Za-z0-9_]*)$/i.test(t)) return true;
  if (/^<[^<>]*>$/.test(t)) return true; // <token>, <bot_token>, <>
  if (/^\$\{[^}]*\}$/.test(t)) return true; // ${VAR}, ${VAR:-default}
  if (/^\{\{[^}]*\}\}$/.test(t)) return true; // {{var}}
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(t)) return true; // $VAR
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(t)) return true; // %VAR%
  if (/^\.+$/.test(t) || t === '…' || t === '[...]') return true; // ..., ....
  if (/^\*+$/.test(t) || /^x{3,}$/i.test(t)) return true; // ***, xxxx
  if (/^(?:null|none|undefined|~|n\/a)$/i.test(t)) return true;
  return false;
}

function isAlreadyRedactedValue(raw) {
  return String(raw === undefined || raw === null ? '' : raw).includes(REDACTED);
}

function isRealBearerToken(token) {
  const t = String(token || '');
  if (!t || isPlaceholderValue(t)) return false;
  if (t.length >= 20) return true;
  if (t.length >= 12) return true;
  // Shorter tokens count as real only when they look like one (letters + digits).
  return t.length >= 8 && /[A-Za-z]/.test(t) && /\d/.test(t);
}

/* ---------------- replacement plumbing ---------------- */

function applyPattern(text, regex, makeReplacement) {
  let count = 0;
  const out = text.replace(regex, (...args) => {
    const replacement = makeReplacement(...args);
    if (replacement !== args[0]) count++;
    return replacement;
  });
  return { text: out, count };
}

/* ---------------- key/value patterns ---------------- */

const QUOTED_RE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;
const BARE_KEY_RE = String.raw`[A-Za-z_][A-Za-z0-9_.\-]*`;
const KEY_RE = `(?:${QUOTED_RE}|${BARE_KEY_RE})`;
const QUOTED_VALUE_RE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;

// `"key": "value"`, `key: "value"`, `KEY="value"`, `password = 'value'` ...
const QUOTED_KV_RE = new RegExp(`(${KEY_RE})([ \\t]*[:=][ \\t]*)(${QUOTED_VALUE_RE})`, 'g');

// Whole-line assignments (env and YAML), so an unquoted value with spaces
// is redacted to the end of the line instead of just its first word.
const LINE_KV_RE = /^([ \t]*-?[ \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_.\-]*)([ \t]*[:=][ \t]*)([^\r\n]*)$/gm;

// Inline assignments: `key=value` in a command line, `key: value` in prose,
// `"token": 12345` in JSON-ish text. Value is a single unquoted token.
const INLINE_KV_RE = new RegExp(`(${KEY_RE})([ \\t]*[:=][ \\t]*)([^\\s,;}\\]]+)`, 'g');

function redactQuotedKv(text) {
  return applyPattern(text, QUOTED_KV_RE, (full, key, sep, val) => {
    if (!isSensitiveKey(stripOuterQuotes(key))) return full;
    const inner = val.slice(1, -1);
    if (isPlaceholderValue(inner) || isAlreadyRedactedValue(inner)) return full;
    return `${key}${sep}${val[0]}${REDACTED}${val[0]}`;
  });
}

function findClosingQuote(s, quote) {
  let escaped = false;
  for (let i = 1; i < s.length; i++) {
    const ch = s[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === quote) return i;
  }
  return -1;
}

function redactLineKv(text) {
  return applyPattern(text, LINE_KV_RE, (full, prefix, key, sep, rest) => {
    if (!isSensitiveKey(key)) return full;
    const trailingWsMatch = rest.match(/[ \t]*$/);
    const trailingWs = trailingWsMatch ? trailingWsMatch[0] : '';
    const main = trailingWs ? rest.slice(0, -trailingWs.length) : rest;
    if (!main.trim()) return full;

    const first = main[0];
    if (first === '"' || first === "'") {
      const close = findClosingQuote(main, first);
      if (close === -1) return full;
      const inner = main.slice(1, close);
      if (isPlaceholderValue(inner) || isAlreadyRedactedValue(inner)) return full;
      return `${prefix}${key}${sep}${first}${REDACTED}${first}${main.slice(close + 1)}${trailingWs}`;
    }

    // Unquoted: value runs to end of line, minus a trailing ` # comment`.
    let core = main;
    let suffix = '';
    const commentIdx = main.search(/[ \t]#/);
    if (commentIdx !== -1) {
      let coreEnd = commentIdx;
      while (coreEnd > 0 && /[ \t]/.test(main[coreEnd - 1])) coreEnd--;
      core = main.slice(0, coreEnd);
      suffix = main.slice(coreEnd);
    }
    const value = core.trim();
    if (!value) return full;
    // Nested/flow values and block scalars carry their secrets on later
    // lines (or in nested pairs), not in this token.
    if (value[0] === '{' || value[0] === '[' || value[0] === '|' || value[0] === '>') return full;
    if (isPlaceholderValue(value) || isAlreadyRedactedValue(value)) return full;
    return `${prefix}${key}${sep}${REDACTED}${suffix}${trailingWs}`;
  });
}

function redactInlineKv(text) {
  return applyPattern(text, INLINE_KV_RE, (full, key, sep, token, offset, whole) => {
    if (!isSensitiveKey(stripOuterQuotes(key))) return full;
    // Inside a ${...} reference (`${API_KEY:-default}`) the "value" is template syntax.
    if (typeof offset === 'number' && offset >= 2 && whole.slice(offset - 2, offset) === '${') return full;
    if (!token) return full;
    const first = token[0];
    if (first === '"' || first === "'") return full; // handled by the quoted pass
    if (first === '{' || first === '[') return full;
    if (token.includes('${')) return full; // truncated `${VAR` placeholder (token stops at `}`)
    const lower = token.toLowerCase();
    if (lower === 'bearer' || lower === 'basic') return full; // scheme word; the token after it is handled separately

    // Keep sentence punctuation that happens to trail the value.
    let suffix = '';
    let core = token;
    const punct = core.match(/[.,;:!?)\]]+$/);
    if (punct && core.length > punct[0].length) {
      suffix = punct[0];
      core = core.slice(0, core.length - suffix.length);
    }
    if (!core || core === REDACTED || core.startsWith('[REDACTED')) return full;
    if (isPlaceholderValue(core) || isAlreadyRedactedValue(core)) return full;
    return `${key}${sep}${REDACTED}${suffix}`;
  });
}

/* ---------------- standalone token patterns ---------------- */

const PEM_RE = /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?(?:-----END[^-]*PRIVATE KEY-----|$)/g;
const URL_CREDENTIALS_RE = /\b([A-Za-z][A-Za-z0-9+.\-]*:\/\/)([^\s/:@]+):([^\s/@]+)@/g;
const JWT_RE = /\beyJ[A-Za-z0-9_\-]*\.eyJ[A-Za-z0-9_\-]*\.[A-Za-z0-9_\-]+={0,2}/g;
// No leading \b: bot tokens also appear glued to `bot` in API URLs
// (`https://api.telegram.org/bot<id>:<token>/sendMessage`).
const TELEGRAM_RE = /(?<![0-9])\d{8,10}:[A-Za-z0-9_\-]{35,}/g;
const AWS_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b/g;
const GOOGLE_RE = /\bAIza[0-9A-Za-z_\-]{10,}/g;
const GITHUB_RE = /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{10,}\b|\bgithub_pat_[A-Za-z0-9_]{10,}\b/g;
const SLACK_RE = /\bxox[abpers]-[A-Za-z0-9_\-]{10,}\b/g;
const SK_RE = /\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{10,}\b|\bsk_(?:live|test)_[A-Za-z0-9]{10,}\b/g;

/**
 * Redacts secrets in `text`. Returns { text, count } where count is the
 * number of values/tokens replaced.
 */
function redactSecrets(input) {
  let text = input === undefined || input === null ? '' : String(input);
  let count = 0;
  const run = (result) => {
    text = result.text;
    count += result.count;
  };

  // PEM private key blocks first: they span lines and contain base64 that
  // key/value patterns should never see piecemeal.
  run(applyPattern(text, PEM_RE, () => REDACTED));

  // `scheme://user:password@host` -> keep scheme and user, drop the password.
  run(
    applyPattern(text, URL_CREDENTIALS_RE, (full, scheme, user, pass) => {
      if (isPlaceholderValue(pass) || isPlaceholderValue(user)) return full;
      return `${scheme}${user}:${REDACTED}@`;
    })
  );

  // Well-known token shapes, wherever they appear.
  for (const re of [JWT_RE, TELEGRAM_RE, AWS_RE, GOOGLE_RE, GITHUB_RE, SLACK_RE, SK_RE]) {
    run(applyPattern(text, re, () => REDACTED));
  }

  // `Bearer <token>` with a real-looking token (not `<token>` and friends).
  run(
    applyPattern(text, /\b(Bearer)[ \t]+([A-Za-z0-9._~+\/=\-]+)/gi, (full, word, token) => {
      if (!isRealBearerToken(token)) return full;
      return `${word} ${REDACTED}`;
    })
  );

  // Key/value pairs: quoted anywhere, whole-line env/YAML, then inline tokens.
  run(redactQuotedKv(text));
  run(redactLineKv(text));
  run(redactInlineKv(text));

  return { text, count };
}

/**
 * Whether redaction is on. Default ON; `BRIDGE_REDACT_SECRETS=0` (or an
 * explicit boolean in an options object) turns it off. Read fresh on every
 * call so tests and long-running processes see env changes immediately.
 */
function isRedactEnabled(arg) {
  if (typeof arg === 'boolean') return arg;
  let env = process.env;
  if (arg && typeof arg === 'object') {
    if (typeof arg.redactSecrets === 'boolean') return arg.redactSecrets;
    if (typeof arg.redact === 'boolean') return arg.redact;
    if (typeof arg.enabled === 'boolean') return arg.enabled;
    if (arg.env && typeof arg.env === 'object') env = arg.env;
  }
  const v = env ? env.BRIDGE_REDACT_SECRETS : undefined;
  if (v === undefined || v === null) return true;
  return String(v).trim() !== '0';
}

/* ---------------- Gemini Enterprise policy refusal ---------------- */

const POLICY_REFUSAL_PHRASE = 'security policy violation';

const POLICY_REFUSAL_MESSAGE =
  'The prompt was blocked by the Gemini Enterprise security policy: Gemini Enterprise cannot reply ' +
  'because the input prompt is a security policy violation, likely because tool output contained ' +
  'credentials or personal data. Remove credentials or personal data from tool results and try again.';

function isPolicyRefusal(text) {
  return typeof text === 'string' && text.toLowerCase().includes(POLICY_REFUSAL_PHRASE);
}

const api = redactSecrets;
api.redactSecrets = redactSecrets;
api.isRedactEnabled = isRedactEnabled;
api.redactEnabled = isRedactEnabled;
api.isSensitiveKey = isSensitiveKey;
api.isPlaceholderValue = isPlaceholderValue;
api.isPolicyRefusal = isPolicyRefusal;
api.isSecurityPolicyViolation = isPolicyRefusal;
api.POLICY_REFUSAL_MESSAGE = POLICY_REFUSAL_MESSAGE;
api.POLICY_MESSAGE = POLICY_REFUSAL_MESSAGE;
api.REDACTED = REDACTED;
api.default = redactSecrets;

module.exports = api;
module.exports.default = api;
