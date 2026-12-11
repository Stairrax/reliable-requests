import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { streamChat, RequestTimeoutError, InvalidStreamEventError } from '../index.js';

const base = { endpoint: 'http://127.0.0.1:11434', protocol: 'ollama', model: 'test', messages: [], retries: 0, timeoutMs: 2000 };
const delta = text => JSON.stringify({ message: { content: text } }) + '\n';
const done = '{"done":true,"done_reason":"stop"}\n';
const end = { done: true, value: undefined };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

for (const protocol of ['ollama', 'openai']) {
  const text = value => protocol === 'ollama' ? delta(value) : 'data: ' + JSON.stringify({ choices: [{ delta: { content: value } }] }) + '\n\n';
  const completion = protocol === 'ollama' ? done : 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  test(protocol + ': for await preserves retry and reset', async () => {
    let calls = 0;
    const events = [];
    let answer = '';
    const it = streamChat({ ...base, protocol, retries: 1, fetchImpl: async () => new Response(++calls === 1 ? text('old') : text('new') + completion) });
    for await (const event of it) {
      events.push(event);
      if (event.type === 'reset') answer = '';
      if (event.type === 'delta') answer += event.text;
    }
    assert.equal(answer, 'new');
    assert.deepEqual(events.map(e => e.type), ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']);
    assert.equal(events.at(-1).finishReason, 'stop');
    assert.deepEqual(await it.next(), end);
  });
}

test('lazy start, self iteration, return before next', async () => {
  let calls = 0;
  const signal = new AbortController().signal;
  const it = streamChat({ ...base, signal, fetchImpl: async () => { calls++; return new Response(done); } });
  assert.equal(it[Symbol.asyncIterator](), it);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  assert.deepEqual(await it.return(), end);
  assert.deepEqual(await it.next(), end);
  assert.equal(calls, 0);
});

test('parallel next requests are FIFO', async () => {
  const it = streamChat({ ...base, fetchImpl: async () => new Response(delta('a') + delta('b') + done) });
  const results = await Promise.all(Array.from({ length: 6 }, () => it.next()));
  assert.deepEqual(results.map(r => r.value?.type), ['attempt', 'delta', 'delta', 'done', undefined, undefined]);
  assert.deepEqual(results.slice(1, 3).map(r => r.value.text), ['a', 'b']);
  assert.deepEqual(results.slice(4), [end, end]);
});

test('return interrupts pending next requests and an uncooperative fetch', async () => {
  const gate = deferred();
  const signal = new AbortController().signal;
  const it = streamChat({ ...base, signal, fetchImpl: () => { gate.resolve(); return new Promise(() => {}); } });
  assert.equal((await it.next()).value.type, 'attempt');
  await gate.promise;
  const a = it.next();
  const b = it.next();
  assert.deepEqual(await it.return(), end);
  assert.deepEqual(await Promise.all([a, b]), [end, end]);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('return interrupts a stalled delta and releases reader', async () => {
  let cancelled = false;
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(delta('a').repeat(100))); }, cancel() { cancelled = true; } });
  const it = streamChat({ ...base, fetchImpl: async () => new Response(body) });
  await it.next();
  assert.equal((await it.next()).value.text, 'a');
  await sleep(20);
  assert.deepEqual(await it.return(), end);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('abandoned consumer times out without next and removes caller listener', async () => {
  const signal = new AbortController().signal;
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(delta('a').repeat(100))); } });
  const it = streamChat({ ...base, signal, timeoutMs: 150, idleTimeoutMs: 50, fetchImpl: async () => new Response(body) });
  await it.next();
  assert.equal((await it.next()).value.text, 'a');
  await sleep(250);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  await assert.rejects(it.next(), RequestTimeoutError);
  assert.deepEqual(await it.next(), end);
});

for (const reason of [null, false, 0, '', Object.freeze(new Error('stop'))]) {
  test('pending next preserves caller reason: ' + String(reason), async () => {
    const caller = new AbortController();
    const it = streamChat({ ...base, signal: caller.signal, fetchImpl: () => new Promise(() => {}) });
    await it.next();
    const a = it.next();
    const b = it.next();
    const rejection = a.then(() => assert.fail('resolved'), e => assert.equal(e, reason));
    caller.abort(reason);
    await rejection;
    assert.deepEqual(await b, end);
    assert.deepEqual(await it.next(), end);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
  });
}

test('pre-aborted signal rejects first next without transport', async () => {
  let calls = 0;
  const caller = new AbortController(); caller.abort(null);
  const it = streamChat({ ...base, signal: caller.signal, fetchImpl: async () => { calls++; return new Response(done); } });
  await it.next().then(() => assert.fail('resolved'), e => assert.equal(e, null));
  assert.deepEqual(await it.next(), end);
  assert.equal(calls, 0);
});

test('throw closes pending transport and preserves supplied error', async () => {
  const reason = Object.freeze(new Error('consumer'));
  const it = streamChat({ ...base, fetchImpl: () => new Promise(() => {}) });
  await it.next();
  const pending = it.next();
  await it.throw(reason).then(() => assert.fail('resolved'), e => assert.equal(e, reason));
  assert.deepEqual(await pending, end);
  assert.deepEqual(await it.next(), end);
});

test('iterator delivers valid event before parser failure', async () => {
  const it = streamChat({ ...base, fetchImpl: async () => new Response(delta('valid') + '{bad}\n') });
  await it.next();
  assert.equal((await it.next()).value.text, 'valid');
  await assert.rejects(it.next(), InvalidStreamEventError);
  assert.deepEqual(await it.next(), end);
});

test('callback option is rejected on first next', async () => {
  const it = streamChat({ ...base, onEvent() {} });
  await assert.rejects(it.next(), /does not accept onEvent/);
  assert.deepEqual(await it.next(), end);
});

test('break on retry does not start another request', async () => {
  let calls = 0;
  for await (const event of streamChat({ ...base, retries: 2, fetchImpl: async () => { calls++; return new Response(delta('a')); } })) {
    if (event.type === 'retry') break;
  }
  assert.equal(calls, 1);
});
