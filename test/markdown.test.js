'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { domToMarkdown } = require('../chrome-extension/markdown');
const { parseToolCalls } = require('../lib/toolcalls');

// Minimal DOM: enough for markdown.js, which only walks childNodes/parentNode.
function el(tagName, attrs, ...kids) {
  const node = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    attrs: attrs || {},
    childNodes: [],
    parentNode: null,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
  };
  for (const k of kids) {
    const child = typeof k === 'string' ? { nodeType: 3, nodeValue: k, parentNode: null } : k;
    child.parentNode = node;
    node.childNodes.push(child);
  }
  return node;
}

// Shape of a Gemini reply: header with the language and copy button, then <pre><code>.
function geminiCodeBlock(lang, code) {
  return el(
    'code-block',
    {},
    el(
      'div',
      { class: 'code-block' },
      el(
        'div',
        { class: 'code-block-decoration header-formatted' },
        el('span', {}, lang),
        el('div', { class: 'buttons' }, el('button', { 'aria-label': 'Copy code' }, el('mat-icon', { fonticon: 'content_copy' }, 'content_copy')))
      ),
      el('div', { class: 'formatted-code-block-internal-container' }, el('pre', {}, el('code', { class: 'code-container' }, code)))
    )
  );
}

test('Gemini code block gets its fence and language back, without button text', () => {
  const code = '{"name": "read_file", "arguments": {"path": "C:\\\\Users\\\\me\\\\notes.txt"}}';
  const root = el('div', { class: 'markdown' }, el('p', {}, "I'll read it."), geminiCodeBlock('tool_call', code));
  const md = domToMarkdown(root);
  assert.equal(md, "I'll read it.\n\n```tool_call\n" + code + '\n```');
  assert.doesNotMatch(md, /content_copy|Copy code/);

  const parsed = parseToolCalls(md, [{ type: 'function', function: { name: 'read_file' } }]);
  assert.equal(parsed.calls[0].arguments.path, 'C:\\Users\\me\\notes.txt');
  assert.equal(parsed.content, "I'll read it.");
});

test('ChatGPT/Claude style: language from the code class', () => {
  const root = el(
    'div',
    {},
    el('pre', {}, el('div', {}, el('div', {}, 'json'), el('div', {}, el('code', { class: 'hljs language-json' }, '{"a": 1}'))))
  );
  assert.equal(domToMarkdown(root), '```json\n{"a": 1}\n```');
});

test('code that contains a fence line gets a longer outer fence', () => {
  const root = el('div', {}, geminiCodeBlock('markdown', 'text\n```js\nx\n```'));
  assert.equal(domToMarkdown(root), '````markdown\ntext\n```js\nx\n```\n````');
});

test('inline formatting, lists, and thinking panel', () => {
  const root = el(
    'div',
    {},
    el('model-thoughts', {}, el('p', {}, 'secret reasoning')),
    el('p', {}, 'Use ', el('code', {}, 'npm test'), ' and ', el('strong', {}, 'stop'), '.'),
    el('ol', {}, el('li', {}, 'one'), el('li', {}, 'two'))
  );
  assert.equal(domToMarkdown(root), 'Use `npm test` and **stop**.\n\n1. one\n2. two');
});

test('Gemini Enterprise shadowRoot + slot + md-icon + ucs-thinking', () => {
  const slottedCode = el(
    'pre',
    {},
    el('code', { class: 'language-tool_call' }, '{"name":"read_file","arguments":{"path":"a.txt"}}')
  );
  const slot = {
    nodeType: 1,
    tagName: 'SLOT',
    attrs: {},
    childNodes: [],
    parentNode: null,
    getAttribute() {
      return null;
    },
    assignedNodes() {
      return [slottedCode];
    }
  };
  const host = el('ucs-markdown', {}, slottedCode);
  host.shadowRoot = {
    nodeType: 11,
    host,
    childNodes: [
      el('ucs-thinking', {}, el('p', {}, 'hidden enterprise reasoning')),
      el('md-icon', {}, 'content_copy'),
      el('span', { class: 'google-symbols' }, 'thumb_up'),
      el('p', {}, 'Enterprise answer:'),
      slot
    ]
  };
  assert.equal(
    domToMarkdown(host),
    'Enterprise answer:\n\n```tool_call\n{"name":"read_file","arguments":{"path":"a.txt"}}\n```'
  );
});
