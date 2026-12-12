'use strict';

/**
 * Waits for a busy webchat tab instead of failing the request.
 *
 * A tab answers `tab_busy` while it is still generating (e.g. a prompt from
 * before a bridge restart). That is not a dead end: the prompt was refused
 * before anything was typed, so it can be resent in full once a tab frees
 * up. sendWithBusyWait drives that loop with every side effect injected, so
 * cli.js owns the tab lease and this module owns only the retry policy:
 *
 *   send()          attempt the prompt on the caller's current tab
 *   markBusy(err)   cool the current tab down (called before release())
 *   release()       give the current tab back
 *   acquire(err, remainingMs)
 *                   lease the next tab (the same tab in "current" thread
 *                   mode, any tab otherwise) and make it current for send()
 *   waitMs          total busy budget; 0 keeps the old fail-fast behaviour
 *   now()           clock in ms (injectable for tests)
 *   log(info)       { phase: 'waiting' | 'recovered', attempts, elapsedMs,
 *                     remainingMs, waitMs } — 'waiting' fires once per run
 *
 * A non-busy error, an exhausted budget, or an acquire() failure throws
 * immediately.
 */

function isBusyError(err) {
  return Boolean(err && (err.type === 'tab_busy' || err.errorType === 'tab_busy'));
}

async function sendWithBusyWait({
  send,
  acquire,
  release,
  markBusy,
  waitMs = 0,
  now = () => Date.now(),
  log = null
} = {}) {
  if (typeof send !== 'function') throw new TypeError('sendWithBusyWait requires a send() function');
  const budget = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0;
  const startedAt = now();
  const deadline = startedAt + budget;
  let waits = 0;

  for (;;) {
    try {
      const result = await send();
      if (waits && typeof log === 'function') {
        log({ phase: 'recovered', attempts: waits, elapsedMs: Math.max(0, now() - startedAt), waitMs: budget });
      }
      return result;
    } catch (err) {
      if (!isBusyError(err) || budget <= 0) throw err;
      const remainingMs = deadline - now();
      if (remainingMs <= 0 || typeof acquire !== 'function') throw err;
      waits++;
      // Mark before releasing, while the caller still knows its current tab:
      // the pool then keeps that tab out until the refusal has cooled down.
      if (typeof markBusy === 'function') markBusy(err);
      if (typeof release === 'function') release();
      if (waits === 1 && typeof log === 'function') {
        log({
          phase: 'waiting',
          attempts: waits,
          elapsedMs: Math.max(0, budget - remainingMs),
          remainingMs,
          waitMs: budget
        });
      }
      await acquire(err, remainingMs);
    }
  }
}

module.exports = sendWithBusyWait;
module.exports.sendWithBusyWait = sendWithBusyWait;
module.exports.isBusyError = isBusyError;
