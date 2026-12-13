'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildFullPrompt,
  buildDeltaPrompt,
  buildCorrection,
  toolProtocol,
  resolveToolStyle,
  styleForPlatform
} = require('../lib/prompt');

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write a file',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content']
      }
    }
  }
];

const sys = { role: 'system', content: 'You help with my notes.' };
const user = { role: 'user', content: 'What is in notes.txt?' };
const call = { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } };
const assistant = { role: 'assistant', content: null, tool_calls: [call] };
const result = { role: 'tool', tool_call_id: 'call_1', content: 'hello' };
const errResult = { role: 'tool', tool_call_id: 'call_1', content: 'boom', is_error: true };

// Wording the script style must never use (see opencode-brief-scriptstyle.md).
const BANNED = /\bagent\b|\bharness\b|reasoning engine|built-in|\bconnectors?\b|you cannot|even if your/i;

function assertClean(text) {
  assert.doesNotMatch(text, BANNED);
}

function withToolStyleEnv(value, fn) {
  const prev = process.env.BRIDGE_TOOL_STYLE;
  try {
    if (value === undefined) delete process.env.BRIDGE_TOOL_STYLE;
    else process.env.BRIDGE_TOOL_STYLE = value;
    return fn();
  } finally {
    if (prev === undefined) delete process.env.BRIDGE_TOOL_STYLE;
    else process.env.BRIDGE_TOOL_STYLE = prev;
  }
}

test('script style full prompt: format, command list, script vocabulary only', () => {
  const text = buildFullPrompt([sys, user, assistant, result, errResult], { tools: TOOLS, style: 'script' });
  assert.match(text, /# Commands my local script supports/);
  assert.match(text, /I run a local script that carries out commands on my computer\./);
  assert.match(text, /paste the script's output back to you/);
  assert.match(text, /```tool_call\n\{"name": "<command>", "arguments": \{ \.\.\. \}\}\n```/);
  assert.match(text, /escape backslashes/);
  assert.match(text, /stop and wait for the output/);
  assert.match(text, /Write only the commands listed below/);
  assert.match(text, /answer normally without a tool_call block/);
  assert.match(text, /use obvious placeholders for personal data/);
  assert.match(text, /### read_file\nRead a file\nParameters \(JSON Schema\):/);
  assert.match(text, /### write_file\nWrite a file\nParameters \(JSON Schema\):/);
  assert.match(text, /\[Notes from my app\]:\nYou help with my notes\./);
  assert.match(text, /\[User\]:\nWhat is in notes\.txt\?/);
  assert.match(text, /\[Assistant\]:\n```tool_call\n\{"name":"read_file","arguments":\{"path":"notes\.txt"\}\}\n```/);
  assert.match(text, /\[Script output: read_file \(call_1\)\]:\nhello/);
  assert.match(text, /\[Script output: read_file \(call_1\) \(failed\)\]:\nboom/);
  assert.match(text, /Write the next reply now: a tool_call block for the next command, or your answer in plain text\./);
  assert.doesNotMatch(text, /\[System\]|\[Tool Result|Tool-calling protocol|Available tools/);
  assertClean(text);
});

test('script style delta prompt: script output, reminder, closing cue, updated notes', () => {
  const text = buildDeltaPrompt([result], { tools: TOOLS, style: 'script', allMessages: [sys, user, assistant, result] });
  assert.match(text, /\[Script output: read_file \(call_1\)\]:\nhello/);
  assert.match(text, /\(Reminder: write each command as a ```tool_call block/);
  assert.match(text, /using only these commands: read_file, write_file/);
  assert.match(text, /stop and wait for the output I paste back/);
  assert.match(text, /Write the next reply now: a tool_call block for the next command/);
  assert.doesNotMatch(text, /Tool Result|\[System|Reminder: call tools/);
  assertClean(text);

  const updated = buildDeltaPrompt([user], {
    tools: TOOLS,
    platform: 'Gemini Enterprise',
    toolsChanged: true,
    systemMessages: [{ role: 'system', content: 'Fresh notes for this chat.' }]
  });
  assert.match(updated, /The commands my script supports have changed\./);
  assert.match(updated, /# Commands my local script supports/);
  assert.match(updated, /\[Notes from my app\]:\nFresh notes for this chat\./);
  assert.doesNotMatch(updated, /\[System/);
  assertClean(updated);
});

test('script style correction: my script could not use your last command', () => {
  const text = buildCorrection(['the JSON was not valid'], TOOLS, 'script');
  assert.match(text, /My script could not use your last command:/);
  assert.match(text, /- the JSON was not valid/);
  assert.match(text, /Write the command again as a ```tool_call block holding valid JSON \{"name": \.\.\., "arguments": \{\.\.\.\}\}/);
  assert.match(text, /using only these commands: read_file, write_file/);
  assert.match(text, /Reply with only the corrected block\(s\)\./);
  assert.doesNotMatch(text, /harness|Available tools/);
  assertClean(text);

  // Same wording via an options object and via the Enterprise platform (auto).
  assert.equal(buildCorrection(['bad'], TOOLS, { style: 'script' }), text.replace('the JSON was not valid', 'bad'));
  assert.match(buildCorrection(['bad'], TOOLS, { platform: 'Gemini Enterprise' }), /My script could not use/);

  const withKept = buildCorrection(['bad'], TOOLS, { style: 'script', keptCalls: [{ name: 'read_file' }] });
  assert.match(withKept, /Already accepted \(do not repeat\): read_file\. Fix only the failed command\(s\) above\./);
  assertClean(withKept);
});

test('script style tool-choice lines use command wording', () => {
  const required = toolProtocol(TOOLS, 'required', undefined, 'script');
  assert.match(required, /In this reply, write at least one command as a tool_call block\./);
  assertClean(required);
  const named = toolProtocol(TOOLS, { type: 'function', function: { name: 'read_file' } }, undefined, { toolStyle: 'script' });
  assert.match(named, /In this reply, write the "read_file" command as a tool_call block\./);
  assertClean(named);
});

const PROTOCOL_SNAPSHOT = [
  '# Tool-calling protocol',
  'You are the reasoning engine of an agent program (the "harness") running on the user\'s computer. The harness owns the tools listed below and runs them for you; you cannot run them yourself. The tools listed below ARE connected and available through the harness, even if your own environment reports otherwise; when you need one, answer with a tool_call block rather than using your own built-in tools.',
  '',
  'To call a tool, reply with a fenced code block whose language is tool_call and whose body is one JSON object:',
  '```tool_call',
  '{"name": "<tool name>", "arguments": { ... }}',
  '```',
  '',
  'Rules:',
  '- One JSON object per tool_call block. To call several tools at once, write several blocks.',
  '- The JSON must be valid: double-quote keys and strings, escape backslashes and quotes (for example "C:\\\\Users\\\\me").',
  '- After your tool_call block(s), stop. The harness runs them and the results come back in the next message as [Tool Result: <name> (<call id>)].',
  '- Never write a tool result yourself, never guess what a tool would return, and do not use your own built-in tools (web search, code execution, extensions, canvas) in place of these tools.',
  '- Use only the tool names listed here, with arguments that match their parameters.',
  '- When you need no tool, answer normally without any tool_call block.',
  '',
  '## Available tools',
  '',
  '### read_file',
  'Read a file',
  'Parameters (JSON Schema): {"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}',
  '',
  '### write_file',
  'Write a file',
  'Parameters (JSON Schema): {"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}'
].join('\n');

test('protocol style output is unchanged (snapshot)', () => {
  withToolStyleEnv(undefined, () => {
    assert.equal(toolProtocol(TOOLS), PROTOCOL_SNAPSHOT);
    assert.equal(toolProtocol(TOOLS, undefined, undefined, 'protocol'), PROTOCOL_SNAPSHOT);
    assert.equal(toolProtocol(TOOLS, undefined, undefined, { platform: 'Gemini' }), PROTOCOL_SNAPSHOT);

    const full = buildFullPrompt([sys, user, assistant, result], { tools: TOOLS });
    assert.ok(full.startsWith(PROTOCOL_SNAPSHOT));
    assert.match(full, /\[System\]:\nYou help with my notes\./);
    assert.match(full, /\[Tool Result: read_file \(call_1\)\]:\nhello/);

    assert.equal(
      buildCorrection(['bad JSON'], TOOLS),
      [
        'Your last reply contained a tool call the harness could not use:',
        '- bad JSON',
        '',
        'Send the tool call(s) again, each as a ```tool_call block holding valid JSON {"name": ..., "arguments": {...}}. Available tools: read_file, write_file.',
        'Reply with only the corrected tool_call block(s). If you no longer need a tool, give your final answer instead.'
      ].join('\n')
    );
  });
});

test('auto picks script for Gemini Enterprise and protocol for the others', () => {
  withToolStyleEnv(undefined, () => {
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise' }), 'script');
    assert.equal(resolveToolStyle({ platform: 'gemini-enterprise' }), 'script');
    assert.equal(resolveToolStyle({ platform: 'vertex' }), 'script');
    assert.equal(resolveToolStyle({ platform: 'Claude' }), 'protocol');
    assert.equal(resolveToolStyle({ platform: 'Gemini' }), 'protocol');
    assert.equal(resolveToolStyle({ platform: 'ChatGPT' }), 'protocol');
    assert.equal(resolveToolStyle({}), 'protocol');
    assert.equal(styleForPlatform('Gemini Enterprise', 'auto'), 'script');
    assert.equal(styleForPlatform('Claude', 'auto'), 'protocol');
    assert.equal(resolveToolStyle('Gemini Enterprise'), 'script');
    assert.equal(resolveToolStyle('Gemini'), 'protocol');
    assert.equal(resolveToolStyle('script'), 'script');

    // Explicit styles beat the platform rule.
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise', style: 'protocol' }), 'protocol');
    assert.equal(resolveToolStyle({ platform: 'Gemini', toolStyle: 'script' }), 'script');

    // Builders get the platform and pick accordingly.
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Gemini Enterprise' }), /^# Commands my local script supports/);
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Gemini' }), /^# Tool-calling protocol/);
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Gemini Enterprise', style: 'protocol' }), /^# Tool-calling protocol/);
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Claude', toolStyle: 'script' }), /^# Commands my local script supports/);
  });
});

test('BRIDGE_TOOL_STYLE forces a style for every platform', () => {
  withToolStyleEnv('protocol', () => {
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise' }), 'protocol');
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Gemini Enterprise' }), /^# Tool-calling protocol/);
    // An explicit builder style still wins over the env setting.
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise', style: 'script' }), 'script');
  });
  withToolStyleEnv('script', () => {
    assert.equal(resolveToolStyle({ platform: 'Gemini' }), 'script');
    assert.match(buildFullPrompt([sys, user], { tools: TOOLS, platform: 'Gemini' }), /^# Commands my local script supports/);
  });
  withToolStyleEnv('auto', () => {
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise' }), 'script');
    assert.equal(resolveToolStyle({ platform: 'Claude' }), 'protocol');
  });
  withToolStyleEnv('nonsense', () => {
    assert.equal(resolveToolStyle({ platform: 'Gemini Enterprise' }), 'script');
    assert.equal(resolveToolStyle({ platform: 'Gemini' }), 'protocol');
  });
});
