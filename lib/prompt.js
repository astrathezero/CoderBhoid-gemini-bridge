'use strict';

/**
 * Turns an OpenAI chat request into the text typed into the webchat box.
 *
 * Two shapes:
 *   - full:  tool protocol + the whole transcript (a fresh webchat conversation)
 *   - delta: only the messages the webchat has not seen yet (a conversation the
 *            bridge already holds open), plus a short protocol reminder
 *
 * Assistant tool calls are written back in the same ```tool_call form the model
 * is asked to produce, and tool results name the tool and call id they answer.
 */

const { toolList } = require('./toolcalls');

const FENCE = '```';

function roleOf(m) {
  const role = m && typeof m.role === 'string' ? m.role : 'user';
  if (role === 'developer') return 'system';
  if (role === 'function') return 'tool';
  return role;
}

/** Text of a message's content; file parts go to collectFile(item). */
function contentText(content, collectFile) {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    if (typeof content === 'object' && typeof content.text === 'string') return content.text;
    return JSON.stringify(content);
  }

  const parts = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    const type = part.type;
    if ((type === 'text' || type === 'input_text' || type === 'output_text') && typeof part.text === 'string') {
      parts.push(part.text);
    } else if (type === 'image_url' && part.image_url) {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url.url;
      if (url && collectFile) collectFile(url);
      parts.push('[image attached]');
    } else if (type === 'input_image' && (part.image_url || part.file_id)) {
      if (collectFile) collectFile(part.file_id || part.image_url);
      parts.push('[image attached]');
    } else if ((type === 'image' || type === 'document') && part.source) {
      if (collectFile) {
        collectFile({
          name: `${type}_${Date.now()}.${type === 'image' ? 'png' : 'pdf'}`,
          type: part.source.media_type || (type === 'image' ? 'image/png' : 'application/pdf'),
          data: part.source.data
        });
      }
      parts.push(`[${type} attached]`);
    } else if (type === 'file' || type === 'input_file' || type === 'binary') {
      if (collectFile) collectFile(part.file || part);
      parts.push('[file attached]');
    } else if (typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('\n');
}

function parseArgs(raw) {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function toolCallBlock(name, args) {
  return `${FENCE}tool_call\n${JSON.stringify({ name, arguments: args })}\n${FENCE}`;
}

/** Map of tool_call_id -> tool name, from every assistant message in the request. */
function toolNamesById(messages) {
  const map = new Map();
  for (const m of messages || []) {
    if (!m || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      if (c && c.id && c.function && c.function.name) map.set(c.id, c.function.name);
    }
  }
  return map;
}

function renderMessage(m, ctx) {
  const role = roleOf(m);
  const text = contentText(m.content, ctx.collectFile).trim();

  if (role === 'system') return `[System]:\n${text}`;
  if (role === 'user') return `[User]:\n${text}`;

  if (role === 'tool') {
    const name = m.name || (m.tool_call_id && ctx.namesById.get(m.tool_call_id)) || 'tool';
    const id = m.tool_call_id ? ` (${m.tool_call_id})` : '';
    return `[Tool Result: ${name}${id}]:\n${text || '(empty result)'}`;
  }

  // assistant
  const pieces = [];
  if (text) pieces.push(text);
  if (Array.isArray(m.tool_calls)) {
    for (const c of m.tool_calls) {
      if (!c || !c.function) continue;
      pieces.push(toolCallBlock(c.function.name, parseArgs(c.function.arguments)));
    }
  } else if (m.function_call && m.function_call.name) {
    pieces.push(toolCallBlock(m.function_call.name, parseArgs(m.function_call.arguments)));
  }
  return `[Assistant]:\n${pieces.join('\n\n') || '(no text)'}`;
}

// Default caps for tool documentation. Harnesses can send a hundred tools with
// page-long descriptions; the webchat only needs enough to call them correctly.
const DEFAULT_TOOL_DOC = { descChars: 500, paramDescChars: 120 };
const SCHEMA_NOISE = new Set(['$schema', '$id', '$comment', 'title', 'examples']);

/** Cuts text to about max chars at a sentence or word boundary. max 0 = no limit. */
function shorten(text, max) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!max || clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'), cut.lastIndexOf('\n\n'));
  const end = sentence > max * 0.5 ? sentence + 1 : Math.max(cut.lastIndexOf(' '), max * 0.8);
  return `${cut.slice(0, end).trim()} …`;
}

function cleanSchema(schema, paramDescChars = 0) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map((s) => cleanSchema(s, paramDescChars));
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (SCHEMA_NOISE.has(k)) continue;
    if (k === 'additionalProperties' && v === false) continue;
    if (k === 'description' && typeof v === 'string') {
      out[k] = shorten(v, paramDescChars);
      continue;
    }
    out[k] = cleanSchema(v, paramDescChars);
  }
  return out;
}

function choiceLine(toolChoice) {
  if (toolChoice === 'required' || toolChoice === 'any') return 'In this reply you must call at least one tool.';
  if (toolChoice && typeof toolChoice === 'object') {
    const name = (toolChoice.function && toolChoice.function.name) || toolChoice.name;
    if (name) return `In this reply you must call the tool "${name}".`;
  }
  return '';
}

/**
 * The tool-calling rules and tool list that open a fresh conversation.
 * toolDoc: { descChars, paramDescChars } caps for descriptions (0 = full text).
 */
function toolProtocol(tools, toolChoice, toolDoc = DEFAULT_TOOL_DOC) {
  const doc = { ...DEFAULT_TOOL_DOC, ...(toolDoc || {}) };
  const list = toolList(tools);
  if (!list.length) return '';

  const lines = [
    '# Tool-calling protocol',
    'You are the reasoning engine of an agent program (the "harness") running on the user\'s computer. The harness owns the tools listed below and runs them for you; you cannot run them yourself.',
    '',
    'To call a tool, reply with a fenced code block whose language is tool_call and whose body is one JSON object:',
    `${FENCE}tool_call`,
    '{"name": "<tool name>", "arguments": { ... }}',
    FENCE,
    '',
    'Rules:',
    '- One JSON object per tool_call block. To call several tools at once, write several blocks.',
    '- The JSON must be valid: double-quote keys and strings, escape backslashes and quotes (for example "C:\\\\Users\\\\me").',
    '- After your tool_call block(s), stop. The harness runs them and the results come back in the next message as [Tool Result: <name> (<call id>)].',
    '- Never write a tool result yourself, never guess what a tool would return, and do not use your own built-in tools (web search, code execution, extensions, canvas) in place of these tools.',
    '- Use only the tool names listed here, with arguments that match their parameters.',
    '- When you need no tool, answer normally without any tool_call block.',
    '',
    '## Available tools'
  ];

  for (const t of list) {
    lines.push('', `### ${t.name}`);
    if (t.description) lines.push(shorten(t.description, doc.descChars));
    if (t.parameters) lines.push(`Parameters (JSON Schema): ${JSON.stringify(cleanSchema(t.parameters, doc.paramDescChars))}`);
  }

  const choice = choiceLine(toolChoice);
  if (choice) lines.push('', choice);
  return lines.join('\n');
}

function reminder(tools, toolChoice) {
  const names = toolList(tools).map((t) => t.name);
  if (!names.length) return '';
  const parts = [
    `(Reminder: call tools only with ${FENCE}tool_call blocks holding {"name": ..., "arguments": {...}}; available tools: ${names.join(', ')}. Never invent tool results.)`
  ];
  const choice = choiceLine(toolChoice);
  if (choice) parts.push(choice);
  return parts.join('\n');
}

function closingCue(hasTools, toolChoice) {
  if (toolChoice === 'none') return "Write the Assistant's next reply now. Do not call any tool in this reply.";
  return hasTools
    ? "Write the Assistant's next reply now: tool_call block(s) or the final answer."
    : "Write the Assistant's next reply now.";
}

function hasActiveTools(tools, toolChoice) {
  return toolChoice !== 'none' && toolList(tools).length > 0;
}

/**
 * Builds the text for a fresh conversation.
 * A lone user message without tools is sent as-is, so simple clients keep a natural chat.
 */
function buildFullPrompt(messages, { tools, toolChoice, collectFile, toolDoc } = {}) {
  const msgs = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const active = hasActiveTools(tools, toolChoice);

  if (!active && msgs.length === 1 && roleOf(msgs[0]) === 'user') {
    return contentText(msgs[0].content, collectFile);
  }

  const ctx = { collectFile, namesById: toolNamesById(msgs) };
  const sections = [];
  if (active) sections.push(toolProtocol(tools, toolChoice, toolDoc));
  if (msgs.length) {
    sections.push('# Conversation so far\n\n' + msgs.map((m) => renderMessage(m, ctx)).join('\n\n'));
  }
  sections.push('---\n' + closingCue(active, toolChoice));
  return sections.join('\n\n');
}

/**
 * Builds the text for a conversation the webchat already holds.
 * @param {Array} newMessages messages after the assistant reply the webchat produced last
 * @param {object} opts.allMessages the whole request, used to name tool results
 * @param {boolean} opts.toolsChanged resend the tool list
 * @param {Array} opts.systemMessages resend these (the system prompt changed)
 */
function buildDeltaPrompt(newMessages, { tools, toolChoice, collectFile, allMessages, toolsChanged, systemMessages, toolDoc } = {}) {
  const msgs = (newMessages || []).filter(Boolean);
  const active = hasActiveTools(tools, toolChoice);
  const ctx = { collectFile, namesById: toolNamesById(allMessages || msgs) };

  const onlyUserText = msgs.length === 1 && roleOf(msgs[0]) === 'user' && !active && !toolsChanged && !(systemMessages || []).length;
  if (onlyUserText) return contentText(msgs[0].content, collectFile);

  const sections = [];
  if (toolsChanged && active) sections.push('The available tools have changed.\n\n' + toolProtocol(tools, toolChoice, toolDoc));
  for (const s of systemMessages || []) {
    sections.push(`[System (updated)]:\n${contentText(s.content, collectFile).trim()}`);
  }
  if (msgs.length) sections.push(msgs.map((m) => renderMessage(m, ctx)).join('\n\n'));
  const tail = [];
  if (active && !toolsChanged) tail.push(reminder(tools, toolChoice));
  tail.push(closingCue(active, toolChoice));
  sections.push('---\n' + tail.join('\n'));
  return sections.join('\n\n');
}

/** Follow-up sent when a reply's tool calls could not be used. */
function buildCorrection(problems, tools) {
  const names = toolList(tools).map((t) => t.name);
  return [
    'Your last reply contained a tool call the harness could not use:',
    ...problems.map((p) => `- ${p}`),
    '',
    `Send the tool call(s) again, each as a ${FENCE}tool_call block holding valid JSON {"name": ..., "arguments": {...}}. Available tools: ${names.join(', ')}.`,
    'Reply with only the corrected tool_call block(s). If you no longer need a tool, give your final answer instead.'
  ].join('\n');
}

module.exports = {
  buildFullPrompt,
  buildDeltaPrompt,
  buildCorrection,
  toolProtocol,
  shorten,
  contentText,
  renderMessage,
  roleOf,
  toolNamesById
};
