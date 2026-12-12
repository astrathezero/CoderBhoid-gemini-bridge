'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFullPrompt, buildDeltaPrompt, toolProtocol, renderMessage } = require('../lib/prompt');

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

const sumParts = (b) => b.system + b.tools + b.tool_results + b.conversation + b.framing;

test('full prompt breakdown: every part present, parts sum to total, text unchanged', () => {
  const msgs = [sys, user, assistant, result];
  let calls = 0;
  let breakdown = null;
  const withCb = buildFullPrompt(msgs, {
    tools: TOOLS,
    maskPii: false,
    onBreakdown: (b) => {
      calls++;
      breakdown = b;
    }
  });
  const withoutCb = buildFullPrompt(msgs, { tools: TOOLS, maskPii: false });
  assert.equal(withCb, withoutCb, 'onBreakdown must not change the prompt text');
  assert.equal(calls, 1, 'onBreakdown called exactly once');
  assert.ok(breakdown, 'breakdown captured');
  assert.equal(breakdown.total, withCb.length);
  assert.equal(sumParts(breakdown), breakdown.total, 'parts + framing sum to total');
  assert.ok(breakdown.system > 0, 'system > 0');
  assert.ok(breakdown.tools > 0, 'tools > 0');
  assert.ok(breakdown.tool_results > 0, 'tool_results > 0');
  assert.ok(breakdown.conversation > 0, 'conversation > 0');
  assert.ok(breakdown.framing >= 0, 'framing >= 0');
  // Exact section lengths: tools is the tool protocol, system/conversation/
  // tool_results are the rendered messages in each role.
  assert.equal(breakdown.tools, toolProtocol(TOOLS, undefined).length);
  assert.equal(breakdown.system, renderMessage(sys, {}).length);
  assert.equal(breakdown.tool_results, renderMessage(result, { namesById: new Map([['call_1', 'read_file']]) }).length);
  const expectedConversation =
    renderMessage(user, {}).length + renderMessage(assistant, {}).length;
  assert.equal(breakdown.conversation, expectedConversation);
});

test('full prompt breakdown: developer role counts as system', () => {
  let breakdown = null;
  buildFullPrompt([{ role: 'developer', content: 'Answer in Thai.' }, user, assistant], {
    tools: TOOLS,
    maskPii: false,
    onBreakdown: (b) => {
      breakdown = b;
    }
  });
  assert.ok(breakdown.system > 0);
  assert.equal(breakdown.system, renderMessage({ role: 'developer', content: 'Answer in Thai.' }, {}).length);
  assert.equal(sumParts(breakdown), breakdown.total);
});

test('delta prompt breakdown without toolsChanged: no tools, reminder in framing', () => {
  let calls = 0;
  let breakdown = null;
  const withCb = buildDeltaPrompt([result], {
    tools: TOOLS,
    allMessages: [sys, user, assistant, result],
    maskPii: false,
    onBreakdown: (b) => {
      calls++;
      breakdown = b;
    }
  });
  const withoutCb = buildDeltaPrompt([result], {
    tools: TOOLS,
    allMessages: [sys, user, assistant, result],
    maskPii: false
  });
  assert.equal(withCb, withoutCb);
  assert.equal(calls, 1);
  assert.equal(breakdown.total, withCb.length);
  assert.equal(sumParts(breakdown), breakdown.total);
  assert.equal(breakdown.tools, 0, 'tool protocol not resent -> tools 0');
  assert.equal(breakdown.system, 0);
  assert.equal(breakdown.conversation, 0);
  assert.ok(breakdown.tool_results > 0);
  assert.ok(breakdown.framing > 0, 'reminder + closing cue land in framing');
});

test('delta prompt breakdown with toolsChanged and resent system messages', () => {
  const updatedSys = { role: 'system', content: 'You are OpenBot. Time: 10:01' };
  let breakdown = null;
  const text = buildDeltaPrompt([result], {
    tools: TOOLS,
    allMessages: [sys, user, assistant, result],
    toolsChanged: true,
    systemMessages: [updatedSys],
    maskPii: false,
    onBreakdown: (b) => {
      breakdown = b;
    }
  });
  assert.equal(breakdown.total, text.length);
  assert.equal(sumParts(breakdown), breakdown.total);
  assert.equal(breakdown.tools, toolProtocol(TOOLS, undefined).length);
  assert.ok(breakdown.tools > 0);
  assert.ok(breakdown.tool_results > 0);
  assert.equal(breakdown.system, `[System (updated)]:\n${updatedSys.content}`.length);
});

test('lone user message paths report everything as conversation', () => {
  let full = null;
  const fullText = buildFullPrompt([user], {
    maskPii: false,
    onBreakdown: (b) => {
      full = b;
    }
  });
  assert.equal(fullText, user.content);
  assert.deepEqual(full, {
    system: 0,
    tools: 0,
    tool_results: 0,
    conversation: user.content.length,
    framing: 0,
    total: user.content.length
  });

  let delta = null;
  const deltaText = buildDeltaPrompt([user], {
    maskPii: false,
    onBreakdown: (b) => {
      delta = b;
    }
  });
  assert.equal(deltaText, user.content);
  assert.deepEqual(delta, full);
});
