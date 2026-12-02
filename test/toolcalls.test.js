'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseToolCalls } = require('../lib/toolcalls');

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
    function: { name: 'exec', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }
  }
];

test('fenced tool_call block becomes a call and leaves the prose as content', () => {
  const r = parseToolCalls("I'll read it.\n\n```tool_call\n{\"name\": \"read_file\", \"arguments\": {\"path\": \"notes.txt\"}}\n```", TOOLS);
  assert.deepEqual(r.calls, [{ name: 'read_file', arguments: { path: 'notes.txt' } }]);
  assert.equal(r.content, "I'll read it.");
  assert.deepEqual(r.problems, []);
});

test('Windows paths survive inside a fence', () => {
  const r = parseToolCalls('```tool_call\n{"name":"read_file","arguments":{"path":"C:\\\\Users\\\\me\\\\notes.txt"}}\n```', TOOLS);
  assert.equal(r.calls[0].arguments.path, 'C:\\Users\\me\\notes.txt');
});

test('accepts the shapes models write: tool/args, name/parameters, function wrapper, arrays', () => {
  const shapes = [
    '{"tool": "read_file", "args": {"path": "a"}}',
    '{"name": "read_file", "parameters": {"path": "a"}}',
    '{"name": "read_file", "arguments": "{\\"path\\": \\"a\\"}"}',
    '{"type": "function", "function": {"name": "read_file", "arguments": {"path": "a"}}}',
    '{"functionCall": {"name": "read_file", "args": {"path": "a"}}}',
    '[{"name": "read_file", "arguments": {"path": "a"}}]'
  ];
  for (const body of shapes) {
    const r = parseToolCalls('```tool_call\n' + body + '\n```', TOOLS);
    assert.deepEqual(r.calls, [{ name: 'read_file', arguments: { path: 'a' } }], body);
  }
});

test('several blocks give several calls', () => {
  const text = '```tool_call\n{"name":"read_file","arguments":{"path":"a"}}\n```\n```tool_call\n{"name":"exec","arguments":{"command":"ls"}}\n```';
  const r = parseToolCalls(text, TOOLS);
  assert.deepEqual(
    r.calls.map((c) => c.name),
    ['read_file', 'exec']
  );
  assert.equal(r.content, '');
});

test('a closing fence inside a JSON string does not end the block', () => {
  const args = { command: 'printf "```js\\ncode\\n```"' };
  const text = '```tool_call\n' + JSON.stringify({ name: 'exec', arguments: args }) + '\n```';
  const r = parseToolCalls(text, TOOLS);
  assert.deepEqual(r.calls[0].arguments, args);
});

test('innerText-style reply (label line, no backticks) still parses and the label is removed', () => {
  const r = parseToolCalls('Checking.\n\ntool_call\n{ "tool": "read_file", "args": { "path": "notes.txt" } }', TOOLS);
  assert.equal(r.calls.length, 1);
  assert.equal(r.content, 'Checking.');
});

test('JSON in a final answer that names no offered tool is left alone', () => {
  const text = 'Here you go:\n\n```json\n{ "name": "my-app", "arguments": { "port": 3000 } }\n```';
  const r = parseToolCalls(text, TOOLS);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(r.problems, []);
  assert.equal(r.content, text);
});

test('no tools offered means no parsing at all', () => {
  const r = parseToolCalls('```tool_call\n{"name":"read_file","arguments":{"path":"a"}}\n```', []);
  assert.deepEqual(r.calls, []);
});

test('unknown tool in a tool_call block is reported, not returned', () => {
  const r = parseToolCalls('```tool_call\n{"name":"run_command","arguments":{"command":"ls"}}\n```', TOOLS);
  assert.deepEqual(r.calls, []);
  assert.match(r.problems[0], /run_command/);
});

test('markdown-eaten backslashes are reported instead of silently ending the loop', () => {
  // What the page shows when the JSON sat in a paragraph: "C:\\Users" became "C:\Users".
  const r = parseToolCalls('Reading: {"tool":"read_file","args":{"path":"C:\\Users\\me\\notes.txt"}}', TOOLS);
  assert.deepEqual(r.calls, []);
  assert.match(r.problems[0], /read_file.*not valid JSON/);
});

test('broken JSON in a tool_call block is reported', () => {
  const r = parseToolCalls('```tool_call\n{"name": "read_file", "arguments": {"path": }\n```', TOOLS);
  assert.deepEqual(r.calls, []);
  assert.equal(r.problems.length, 1);
});

test('missing required argument is reported but the call is kept', () => {
  const r = parseToolCalls('```tool_call\n{"name":"read_file","arguments":{}}\n```', TOOLS);
  assert.equal(r.calls.length, 1);
  assert.match(r.problems[0], /missing required argument\(s\): path/);
});

test('trailing commas are repaired', () => {
  const r = parseToolCalls('```tool_call\n{"name":"read_file","arguments":{"path":"a",},}\n```', TOOLS);
  assert.deepEqual(r.calls, [{ name: 'read_file', arguments: { path: 'a' } }]);
});

test('functions.<name> and case differences resolve to the offered name', () => {
  const r = parseToolCalls('```tool_call\n{"name":"functions.Read_File","arguments":{"path":"a"}}\n```', TOOLS);
  assert.equal(r.calls[0].name, 'read_file');
});
