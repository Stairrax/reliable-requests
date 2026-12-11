import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { streamChat, RequestTimeoutError, StreamTimeoutError } from '../index.js';

const base = { endpoint: 'http://127.0.0.1:11434', protocol: 'ollama', model: 'test', messages: [], retries: 0, timeoutMs: 1000 };
const end = { done: true, value: undefined };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function stalledReader({ firstText = false, cancel = () => Promise.resolve() } = {}) {
  const entered = deferred();
  const read = deferred();
  let first = firstText;
  let cancels = 0;
  let released = false;
  const reader = {
    read() {
      if (first) {
        first = false;
        return Promise.resolve({
          done: false,
          value: new TextEncoder().encode('{"message":{"content":"first"}}\n'),
        });
      }
      entered.resolve();
      return read.promise;
    },
    cancel() { cancels++; return cancel(); },
    releaseLock() { released = true; },
  };
  return {
    entered: entered.promise,
    read,
    response: { ok: true, status: 200, headers: new Headers(), body: { getReader: () => reader } },
    assertReleased() {
      assert.ok(cancels >= 1);
      assert.equal(released, true);
    },
  };
}

for (const action of ['return', 'throw', 'abort']) {
  test(action + ' settles even if a custom reader ignores cancel()', { timeout: 3000 }, async () => {
    const source = stalledReader();
    const caller = new AbortController();
    const reason = Object.freeze(new Error('stop'));
    const it = streamChat({ ...base, signal: caller.signal, fetchImpl: async () => source.response });
    assert.equal((await it.next()).value.type, 'attempt');
    await source.entered;
    const pending = it.next();
    if (action === 'return') {
      assert.deepEqual(await it.return(), end);
      assert.deepEqual(await pending, end);
    } else if (action === 'throw') {
      await it.throw(reason).then(() => assert.fail('resolved'), e => assert.equal(e, reason));
      assert.deepEqual(await pending, end);
    } else {
      const rejected = pending.then(() => assert.fail('resolved'), e => assert.equal(e, null));
      caller.abort(null);
      await rejected;
    }
    source.assertReleased();
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    assert.deepEqual(await it.next(), end);
    source.read.reject(new Error('late custom read rejection'));
    await tick();
  });
}

test('total deadline settles an uncooperative reader and preserves diagnostic', { timeout: 3000 }, async () => {
  const source = stalledReader({ cancel: () => new Promise(() => {}) });
  const caller = new AbortController();
  const it = streamChat({ ...base, timeoutMs: 250, signal: caller.signal, fetchImpl: async () => source.response });
  await it.next();
  await source.entered;
  await assert.rejects(it.next(), e => e instanceof RequestTimeoutError && e.timeoutMs === 250);
  source.assertReleased();
  assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
  assert.deepEqual(await it.next(), end);
});

for (const phase of ['first-text', 'idle']) {
  test(phase + ' deadline interrupts an uncooperative read', { timeout: 3000 }, async () => {
    const source = stalledReader({ firstText: phase === 'idle' });
    const it = streamChat({
      ...base, firstTextTimeoutMs: 200, idleTimeoutMs: 200, fetchImpl: async () => source.response,
    });
    await it.next();
    if (phase === 'idle') assert.equal((await it.next()).value.text, 'first');
    await source.entered;
    await assert.rejects(it.next(), e => e instanceof StreamTimeoutError && e.phase === phase && e.timeoutMs === 200);
    source.assertReleased();
    assert.deepEqual(await it.next(), end);
  });
}

test('break after text closes an uncooperative reader even if cancel throws', { timeout: 3000 }, async () => {
  const source = stalledReader({ firstText: true, cancel: () => { throw new Error('cancel failed'); } });
  for await (const event of streamChat({ ...base, fetchImpl: async () => source.response })) {
    if (event.type === 'delta') {
      await source.entered;
      break;
    }
  }
  source.assertReleased();
});
