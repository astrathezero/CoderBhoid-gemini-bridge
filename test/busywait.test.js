'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sendWithBusyWait } = require('../lib/busywait');

function busyError() {
  const err = new Error('tab is generating');
  err.type = 'tab_busy';
  return err;
}

test('busy refusals are retried until send succeeds', async () => {
  let sends = 0;
  let marks = 0;
  let releases = 0;
  const acquires = [];
  const logs = [];
  const result = await sendWithBusyWait({
    send: async () => {
      sends++;
      if (sends < 3) throw busyError();
      return 'answer';
    },
    markBusy: () => {
      marks++;
    },
    release: () => {
      releases++;
    },
    acquire: async (err, remainingMs) => {
      acquires.push({ type: err.type, remainingMs });
      return { tab: { name: `tab-${acquires.length}` } };
    },
    waitMs: 60000,
    now: () => 1000,
    log: (info) => logs.push(info)
  });
  assert.equal(result, 'answer');
  assert.equal(sends, 3);
  assert.equal(marks, 2);
  assert.equal(releases, 2);
  assert.equal(acquires.length, 2);
  assert.ok(acquires.every((a) => a.type === 'tab_busy' && a.remainingMs > 0 && a.remainingMs <= 60000));
  assert.deepEqual(
    logs.map((l) => l.phase),
    ['waiting', 'recovered'],
    'waiting is logged once, recovery once'
  );
});

test('a non-busy error is thrown at once', async () => {
  let sends = 0;
  let acquires = 0;
  await assert.rejects(
    sendWithBusyWait({
      send: async () => {
        sends++;
        const err = new Error('nope');
        err.type = 'something_else';
        throw err;
      },
      markBusy: () => assert.fail('markBusy must not run'),
      release: () => assert.fail('release must not run'),
      acquire: async () => {
        acquires++;
      },
      waitMs: 60000
    }),
    /nope/
  );
  assert.equal(sends, 1);
  assert.equal(acquires, 0);
});

test('waitMs 0 fails fast on the first busy error', async () => {
  let sends = 0;
  let marks = 0;
  let acquires = 0;
  await assert.rejects(
    sendWithBusyWait({
      send: async () => {
        sends++;
        throw busyError();
      },
      markBusy: () => {
        marks++;
      },
      release: () => assert.fail('release must not run'),
      acquire: async () => {
        acquires++;
      },
      waitMs: 0
    }),
    (err) => err.type === 'tab_busy'
  );
  assert.equal(sends, 1);
  assert.equal(marks, 0);
  assert.equal(acquires, 0);
});

test('a busy error after the deadline is thrown instead of waiting again', async () => {
  let t = 0;
  let sends = 0;
  let marks = 0;
  let acquires = 0;
  await assert.rejects(
    sendWithBusyWait({
      send: async () => {
        sends++;
        t = sends === 1 ? 1000 : 10000; // first refusal leaves budget, second lands past it
        throw busyError();
      },
      markBusy: () => {
        marks++;
      },
      release: () => {},
      acquire: async () => {
        acquires++;
      },
      waitMs: 5000,
      now: () => t
    }),
    (err) => err.type === 'tab_busy'
  );
  assert.equal(sends, 2);
  assert.equal(marks, 1, 'only the in-budget refusal marked the tab busy');
  assert.equal(acquires, 1);
});
