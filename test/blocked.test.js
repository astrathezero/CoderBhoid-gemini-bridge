'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BlockedPromptStore, formatBlockedPrompt, resolveBlockedDir } = require('../lib/blocked');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-blocked-'));
}

test('saves a blocked request with its header and every typed prompt', () => {
  const dir = path.join(tempDir(), 'blocked');
  const store = new BlockedPromptStore({ dir });
  const file = store.save({
    at: '2026-12-12T12:33:29.174Z',
    source: 'openai',
    platform: 'Gemini Enterprise',
    model: 'gemini-enterprise-neon',
    servedModel: 'Gemini 4 Neon',
    thread: { mode: 'continue', id: 'thread-33', url: 'https://example.test/session/1' },
    reasons: ['CUSTOMER_POLICY_VIOLATION'],
    prompts: ['main prompt PII_ID_deadbeef', 'fix prompt']
  });
  assert.ok(file && file.startsWith(dir));
  assert.match(path.basename(file), /^2026-12-12T12-33-29-174Z-\d{3}\.txt$/);
  const body = fs.readFileSync(file, 'utf8');
  assert.match(body, /^at: {7}2026-12-12T12:33:29\.174Z$/m);
  assert.match(body, /^thread: {3}continue thread-33 https:\/\/example\.test\/session\/1$/m);
  assert.match(body, /^reasons: {2}CUSTOMER_POLICY_VIOLATION$/m);
  assert.match(body, /===== prompt 1\/2 \(27 chars\) =====\nmain prompt PII_ID_deadbeef\n/);
  assert.match(body, /===== prompt 2\/2 \(10 chars\) =====\nfix prompt\n/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('keeps only the newest files', () => {
  const dir = tempDir();
  const store = new BlockedPromptStore({ dir, maxFiles: 2 });
  for (let i = 0; i < 4; i++) store.save({ at: new Date(Date.UTC(2026, 11, 12, 10, i)), prompts: [`p${i}`] });
  const files = fs.readdirSync(dir).sort();
  assert.equal(files.length, 2);
  assert.ok(files[0].startsWith('2026-12-12T10-02'));
  assert.ok(files[1].startsWith('2026-12-12T10-03'));
});

test('two blocks in the same millisecond get separate files', () => {
  const dir = tempDir();
  const store = new BlockedPromptStore({ dir });
  const at = '2026-12-12T12:00:00.000Z';
  assert.notEqual(store.save({ at, prompts: ['a'] }), store.save({ at, prompts: ['b'] }));
  assert.equal(fs.readdirSync(dir).length, 2);
});

test('turned off, it writes nothing; a write failure is reported, not thrown', () => {
  assert.equal(new BlockedPromptStore({ dir: null }).save({ prompts: ['x'] }), null);

  const blocker = path.join(tempDir(), 'a-file');
  fs.writeFileSync(blocker, '');
  const errors = [];
  const store = new BlockedPromptStore({ dir: path.join(blocker, 'sub'), onError: (e) => errors.push(e) });
  assert.equal(store.save({ prompts: ['x'] }), null);
  assert.equal(errors.length, 1);
});

test('resolveBlockedDir: unset uses the default, 0/off disables, a path is resolved', () => {
  assert.equal(resolveBlockedDir(undefined, '/d'), '/d');
  assert.equal(resolveBlockedDir('', '/d'), '/d');
  assert.equal(resolveBlockedDir('0', '/d'), null);
  assert.equal(resolveBlockedDir('off', '/d'), null);
  assert.equal(resolveBlockedDir('/tmp/x', '/d'), path.resolve('/tmp/x'));
});

test('a block with no reasons says so', () => {
  assert.match(formatBlockedPrompt({ prompts: [] }), /^reasons: {2}\(none given\)$/m);
});

test('each blocked attempt is listed with its partial reply, or why there is none', () => {
  const body = formatBlockedPrompt({
    prompts: ['p'],
    attempts: [
      { elapsedMs: 14200, partialReply: 'I will now run the upload' },
      { elapsedMs: 21000, partialReply: '' },
      { elapsedMs: 3000, partialReply: null }
    ]
  });
  assert.match(body, /^attempts: 14s, 21s, 3s to block$/m);
  assert.match(body, /===== blocked attempt 1\/3: reply seen before the block \(25 chars\) =====\nI will now run the upload\n/);
  assert.match(body, /blocked attempt 2\/3: reply seen before the block: none \(blocked before any reply text appeared\)/);
  assert.match(body, /blocked attempt 3\/3: reply seen before the block: not reported \(extension older than 2\.2\.1\)/);
  assert.match(formatBlockedPrompt({ prompts: [] }), /^attempts: -$/m);
});
