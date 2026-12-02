'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFullPrompt, buildDeltaPrompt } = require('../lib/prompt');
const { ThreadStore } = require('../lib/threads');

const TOOLS = [
  {
    type: 'function',
    function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }
  }
];

const sys = { role: 'system', content: 'You are OpenBot.' };
const user = { role: 'user', content: 'What is in notes.txt?' };
const call = { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } };
const assistant = { role: 'assistant', content: null, tool_calls: [call] };
const result = { role: 'tool', tool_call_id: 'call_1', content: 'hello' };

test('assistant tool calls and tool results are written out, not "null"', () => {
  const text = buildFullPrompt([sys, user, assistant, result], { tools: TOOLS });
  assert.doesNotMatch(text, /\bnull\b/);
  assert.match(text, /\[Assistant\]:\n```tool_call\n\{"name":"read_file","arguments":\{"path":"notes.txt"\}\}\n```/);
  assert.match(text, /\[Tool Result: read_file \(call_1\)\]:\nhello/);
  assert.match(text, /# Tool-calling protocol/);
});

test('developer role is a system message, not the assistant', () => {
  const text = buildFullPrompt([{ role: 'developer', content: 'Answer in Thai.' }, user], {});
  assert.match(text, /\[System\]:\nAnswer in Thai\./);
  assert.doesNotMatch(text, /\[Assistant\]/);
});

test('a lone user message without tools is sent as-is', () => {
  assert.equal(buildFullPrompt([user], {}), 'What is in notes.txt?');
});

test('delta holds only the new messages plus a reminder', () => {
  const text = buildDeltaPrompt([result], { tools: TOOLS, allMessages: [sys, user, assistant, result] });
  assert.doesNotMatch(text, /OpenBot|What is in notes/);
  assert.match(text, /\[Tool Result: read_file \(call_1\)\]/);
  assert.match(text, /Reminder:/);
});

test('thread store: second turn continues the first conversation and sends the delta', () => {
  const store = new ThreadStore();
  const p1 = store.plan([sys, user], TOOLS);
  assert.equal(p1.mode, 'new');
  store.record(p1, { url: 'https://gemini.google.com/app/abc', reply: { ids: ['call_1'], text: '' } });

  const p2 = store.plan([sys, user, assistant, result], TOOLS);
  assert.equal(p2.mode, 'continue');
  assert.equal(p2.thread.url, 'https://gemini.google.com/app/abc');
  assert.deepEqual(p2.newMessages, [result]);
  assert.equal(p2.toolsChanged, false);
  assert.deepEqual(p2.systemMessages, []);
});

test('thread store: a side request or an edited history opens a new conversation', () => {
  const store = new ThreadStore();
  const p1 = store.plan([sys, user], TOOLS);
  store.record(p1, { url: 'https://x/app/1', reply: { ids: ['call_1'], text: '' } });

  assert.equal(store.plan([{ role: 'user', content: 'Generate a title' }], []).mode, 'new');
  const edited = { role: 'user', content: 'What is in other.txt?' };
  assert.equal(store.plan([sys, edited, assistant, result], TOOLS).mode, 'new');
});

test('thread store: a changed system prompt is resent instead of forcing a new conversation', () => {
  const store = new ThreadStore();
  const p1 = store.plan([sys, user], TOOLS);
  store.record(p1, { url: 'https://x/app/1', reply: { ids: ['call_1'], text: '' } });
  const p2 = store.plan([{ role: 'system', content: 'You are OpenBot. Time: 10:01' }, user, assistant, result], TOOLS);
  assert.equal(p2.mode, 'continue');
  assert.equal(p2.systemMessages.length, 1);
});

test('thread store: text-only replies are matched by their text', () => {
  const store = new ThreadStore();
  const p1 = store.plan([user], []);
  store.record(p1, { url: 'https://x/app/1', reply: { ids: [], text: 'It says hello.' } });
  const p2 = store.plan([user, { role: 'assistant', content: 'It says hello.' }, { role: 'user', content: 'Thanks' }], []);
  assert.equal(p2.mode, 'continue');
  assert.equal(p2.newMessages.length, 1);
});

test('tool docs are capped: long descriptions shortened, schema noise dropped, full text with 0', () => {
  const { toolProtocol } = require('../lib/prompt');
  const long = 'Runs a shell command. ' + 'Quote paths with spaces and prefer absolute paths. '.repeat(40);
  const tools = [
    {
      type: 'function',
      function: {
        name: 'bash',
        description: long,
        parameters: {
          $schema: 'http://json-schema.org/draft-07/schema#',
          type: 'object',
          additionalProperties: false,
          properties: { command: { type: 'string', title: 'Command', description: 'The command. '.repeat(30) } },
          required: ['command']
        }
      }
    }
  ];
  const compact = toolProtocol(tools, undefined, { descChars: 200, paramDescChars: 60 });
  assert.ok(compact.includes('Runs a shell command.'));
  assert.ok(!compact.includes(long), 'description was shortened');
  assert.doesNotMatch(compact, /\$schema|additionalProperties|"title"/);
  assert.match(compact, /"required":\["command"\]/);
  const full = toolProtocol(tools, undefined, { descChars: 0, paramDescChars: 0 });
  assert.ok(full.includes(long.trim()));
  assert.ok(full.length > compact.length * 2);
});
