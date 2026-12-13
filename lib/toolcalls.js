'use strict';

/**
 * Tool-call extraction for webchat replies.
 *
 * A webchat model has no native function calling, so the bridge asks it to
 * write each call as a fenced ```tool_call block holding one JSON object.
 * This module turns the reply text back into OpenAI-style tool calls:
 *
 *   parseToolCalls(text, tools) -> { calls, content, problems }
 *
 *   calls    [{ name, arguments }]  only tools the harness offered
 *   content  the reply with the tool-call blocks removed
 *   problems what was wrong with blocks that were meant as tool calls
 *            (bad JSON, unknown tool, missing required arguments); the
 *            caller can send these back to the model and ask again
 */

// Fence languages that mean "this block is a tool call".
const CALL_LANGS = new Set([
  'tool_call',
  'tool_calls',
  'tool-call',
  'toolcall',
  'function_call',
  'functioncall',
  'tool_code',
  'tool_use'
]);

// Fence languages whose JSON may hold a tool call when it names an offered tool.
const JSON_LANGS = new Set(['', 'json', 'jsonc', 'json5']);

// Label lines that the rendered page leaves above a code block when the fence itself is lost.
const LABEL_LINE = /^[ \t]*(?:tool_call|tool_calls|tool-call|function_call|tool_code|json|jsonc|code snippet)[ \t]*$/i;

function toolList(tools) {
  if (!Array.isArray(tools)) return [];
  const out = [];
  for (const t of tools) {
    if (!t || typeof t !== 'object') continue;
    const fn = t.function && typeof t.function === 'object' ? t.function : t;
    if (typeof fn.name !== 'string' || !fn.name) continue;
    out.push({
      name: fn.name,
      description: typeof fn.description === 'string' ? fn.description : '',
      parameters: fn.parameters || fn.input_schema || fn.inputSchema || null
    });
  }
  return out;
}

function toolNames(tools) {
  return toolList(tools).map((t) => t.name);
}

/** Splits text into fenced code blocks, CommonMark style (fence at line start, closing fence at least as long). */
function findFencedBlocks(text) {
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const line of lines) {
    starts.push(pos);
    pos += line.length + 1;
  }

  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/);
    if (!open) continue;
    const fence = open[1];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = lines[j].match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
    }
    const closed = j < lines.length;
    blocks.push({
      lang: open[2].toLowerCase(),
      body: lines.slice(i + 1, j).join('\n'),
      start: starts[i],
      end: closed ? starts[j] + lines[j].length : text.length,
      closed
    });
    i = j;
  }
  return blocks;
}

/** Finds top-level {...} spans, skipping braces inside JSON strings. */
function findJsonObjects(text) {
  const spans = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end === -1) break;
    spans.push({ start: i, end, body: text.slice(i, end) });
    i = end - 1;
  }
  return spans;
}

/** JSON.parse with the one repair that cannot change meaning: trailing commas. Returns undefined on failure. */
function tryParseJson(raw) {
  const s = String(raw).replace(/^﻿/, '').trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {}
  try {
    return JSON.parse(s.replace(/,(\s*[}\]])/g, '$1'));
  } catch {}
  return undefined;
}

/** Accepts the call shapes models tend to write and returns [{ name, rawArgs, hasArgs }]. */
function normalizeCall(obj) {
  if (Array.isArray(obj)) return obj.flatMap(normalizeCall);
  if (!obj || typeof obj !== 'object') return [];

  if (Array.isArray(obj.tool_calls)) return obj.tool_calls.flatMap(normalizeCall);
  if (obj.functionCall && typeof obj.functionCall === 'object') return normalizeCall(obj.functionCall);
  if (obj.function_call && typeof obj.function_call === 'object') return normalizeCall(obj.function_call);
  if (obj.function && typeof obj.function === 'object' && !Array.isArray(obj.function)) {
    return normalizeCall({ ...obj.function, id: obj.id });
  }

  const name =
    [obj.name, obj.tool, obj.tool_name, obj.toolName, obj.function, obj.recipient_name].find(
      (v) => typeof v === 'string' && v.trim()
    ) || null;
  if (!name) return [];

  const argKeys = ['arguments', 'args', 'parameters', 'input', 'tool_input', 'params'];
  const key = argKeys.find((k) => Object.prototype.hasOwnProperty.call(obj, k));
  return [{ name: name.trim(), rawArgs: key ? obj[key] : undefined, hasArgs: !!key }];
}

function resolveName(name, names) {
  if (names.includes(name)) return name;
  const lower = name.toLowerCase();
  const stripped = lower.replace(/^(?:functions|tools|default_api)\./, '');
  return names.find((n) => n.toLowerCase() === lower) || names.find((n) => n.toLowerCase() === stripped) || null;
}

function coerceArgs(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: {} };
  if (typeof raw === 'string') {
    const parsed = tryParseJson(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, value: parsed };
    return { ok: false };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ok: true, value: raw };
  return { ok: false };
}

function missingRequired(args, schema) {
  if (!schema || !Array.isArray(schema.required)) return [];
  return schema.required.filter((k) => args[k] === undefined);
}

/**
 * @param {string} text   reply text from the webchat (markdown, fences restored by the extension)
 * @param {Array}  tools  OpenAI `tools` from the request; no tools means no parsing
 */
function parseToolCalls(text, tools) {
  const source = typeof text === 'string' ? text.replace(/\r\n/g, '\n') : '';
  const list = toolList(tools);
  if (!list.length || !source.trim()) {
    return { calls: [], validCalls: [], content: source.trim(), problems: [] };
  }
  const names = list.map((t) => t.name);
  const schemas = new Map(list.map((t) => [t.name, t.parameters]));

  const calls = [];
  const validCalls = [];
  const problems = [];
  const removals = [];

  // Checks one candidate object. `intended` = it sat in a tool_call block, so mistakes are reported.
  const consider = (value, intended) => {
    const found = normalizeCall(value);
    let accepted = 0;
    for (const c of found) {
      const name = resolveName(c.name, names);
      if (!name) {
        if (intended) problems.push(`"${c.name}" is not one of the available tools (${names.join(', ')}).`);
        continue;
      }
      const args = coerceArgs(c.rawArgs);
      if (!args.ok) {
        problems.push(`the arguments for "${name}" must be a JSON object.`);
        continue;
      }
      const missing = missingRequired(args.value, schemas.get(name));
      const call = { name, arguments: args.value };
      if (missing.length) {
        problems.push(`"${name}" is missing required argument(s): ${missing.join(', ')}.`);
      } else {
        validCalls.push(call);
      }
      calls.push(call);
      accepted++;
    }
    return accepted;
  };

  const mentionsTool = (body) => {
    const m = body.match(/"(?:name|tool|tool_name|function)"\s*:\s*"([^"]+)"/);
    return m && resolveName(m[1], names) ? resolveName(m[1], names) : null;
  };

  // 1. Fenced blocks.
  const blocks = findFencedBlocks(source);
  let sawIntendedBlock = false;
  for (const b of blocks) {
    const intended = CALL_LANGS.has(b.lang);
    if (!intended && !JSON_LANGS.has(b.lang)) continue;
    if (intended) sawIntendedBlock = true;
    const value = tryParseJson(b.body);
    if (value === undefined) {
      const named = mentionsTool(b.body);
      if (intended || named) {
        problems.push(
          `the ${named ? `"${named}" ` : ''}tool call block is not valid JSON${b.closed ? '' : ' (the block was not closed)'}.`
        );
        removals.push(b);
      }
      continue;
    }
    if (consider(value, intended) > 0 || intended) removals.push(b);
  }

  // 2. No usable fenced call: the page may have dropped the fences, so look for bare JSON objects.
  if (!calls.length && !sawIntendedBlock) {
    const masked = maskSpans(source, blocks);
    for (const span of findJsonObjects(masked)) {
      const body = source.slice(span.start, span.end);
      const value = tryParseJson(body);
      if (value === undefined) {
        const named = mentionsTool(body);
        if (named) {
          problems.push(`the "${named}" tool call is not valid JSON; put it in a \`\`\`tool_call block.`);
          removals.push(span);
        }
        continue;
      }
      if (consider(value, false) > 0) removals.push(span);
    }
  }

  return { calls, validCalls, content: removeSpans(source, removals), problems: dedupe(problems) };
}

function maskSpans(text, spans) {
  let out = text;
  for (const s of spans) {
    out = out.slice(0, s.start) + ' '.repeat(s.end - s.start) + out.slice(s.end);
  }
  return out;
}

function removeSpans(text, spans) {
  if (!spans.length) return tidy(text);
  const sorted = [...spans].sort((a, b) => b.start - a.start);
  let out = text;
  for (const s of sorted) {
    let start = s.start;
    // Drop a bare label line ("tool_call", "JSON") left above the block by the page.
    const before = out.slice(0, start);
    const lastBreak = before.replace(/\n+$/, '').lastIndexOf('\n');
    const prevLine = before.replace(/\n+$/, '').slice(lastBreak + 1);
    if (LABEL_LINE.test(prevLine)) start = lastBreak + 1;
    out = out.slice(0, start) + out.slice(s.end);
  }
  return tidy(out);
}

function tidy(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function dedupe(items) {
  return Array.from(new Set(items));
}

module.exports = {
  parseToolCalls,
  toolList,
  toolNames,
  findFencedBlocks,
  findJsonObjects,
  normalizeCall,
  tryParseJson
};
