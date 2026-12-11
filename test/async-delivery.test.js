import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { getEventListeners } from 'node:events';
import { streamLocalChat, asyncDelivery, InvalidStreamEventError } from '../src/local-chat.js';
import { RequestTimeoutError } from '../src/index.js';

const base = { endpoint: 'http://127.0.0.1:11434', protocol: 'ollama', model: 'test', messages: [], retries: 0, timeoutMs: 2000, onEvent() {} };
const delta = text => JSON.stringify({ message: { content: text } }) + '\n';
const done = '{"done":true}\n';
const sse = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';

for (const protocol of ['ollama', 'openai']) {
  const text = protocol === 'ollama' ? delta('valid') : sse('valid');
  const completion = protocol === 'ollama' ? done : 'data: [DONE]\n\n';
  const invalid = protocol === 'ollama' ? '{broken}\n' : 'data: {broken}\n\n';
  test(protocol + ': delivery retains valid text before a parser error', async () => {
    const events = [];
    await assert.rejects(streamLocalChat({ ...base, protocol, fetchImpl: async () => new Response(text + invalid),
      [asyncDelivery]: event => events.push(event) }), InvalidStreamEventError);
    assert.deepEqual(events.map(e => e.type), ['attempt', 'delta']);
    assert.equal(events[1].text, 'valid');
  });
  test(protocol + ': a slow consumer does not expire the idle clock', async () => {
    const events = [];
    await streamLocalChat({ ...base, protocol, idleTimeoutMs: 100, fetchImpl: async () => new Response(text + completion),
      [asyncDelivery]: async event => { events.push(event.type); if (event.type === 'delta') await sleep(200); } });
    assert.deepEqual(events, ['attempt', 'delta', 'done']);
  });
  test(protocol + ': retry and reset are delivered in order', async () => {
    let calls = 0;
    const types = [];
    await streamLocalChat({ ...base, protocol, retries: 1, fetchImpl: async () => new Response(text + (++calls === 1 ? '' : completion)),
      [asyncDelivery]: async event => { types.push(event.type); await Promise.resolve(); } });
    assert.deepEqual(types, ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']);
  });
}

test('deadline interrupts delivery of attempt before transport starts', async () => {
  let calls = 0;
  await assert.rejects(streamLocalChat({ ...base, timeoutMs: 60, fetchImpl: async () => { calls++; return new Response(done); },
    [asyncDelivery]: () => new Promise(() => {}) }), RequestTimeoutError);
  assert.equal(calls, 0);
});

test('deadline interrupts delivery of delta and releases reader lock', async () => {
  let cancelled = false;
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(delta('a'))); }, cancel() { cancelled = true; } });
  await assert.rejects(streamLocalChat({ ...base, timeoutMs: 100, fetchImpl: async () => new Response(body),
    [asyncDelivery]: event => event.type === 'delta' ? new Promise(() => {}) : undefined }), RequestTimeoutError);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

for (const reason of [null, false, 0, '', Object.freeze(new Error('stop'))]) {
  test('abort during delta preserves ' + String(reason) + ' and releases lock', async () => {
    const caller = new AbortController();
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(delta('a'))); } });
    let entered;
    const gate = new Promise(resolve => { entered = resolve; });
    const run = streamLocalChat({ ...base, signal: caller.signal, fetchImpl: async () => new Response(body),
      [asyncDelivery]: event => { if (event.type === 'delta') { entered(); return new Promise(() => {}); } } });
    await gate;
    caller.abort(reason);
    await run.then(() => assert.fail('resolved'), e => assert.equal(e, reason));
    assert.equal(body.locked, false);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
  });
}

test('callback path ignores a returned promise and starts transport synchronously', async () => {
  let calls = 0;
  const run = streamLocalChat({ ...base, onEvent: () => new Promise(() => {}), fetchImpl: async () => { calls++; return new Response(done); } });
  assert.equal(calls, 1);
  await run;
});

test('delivery removes its abort listener between events', async () => {
  let count = 0;
  let peak = 0;
  await streamLocalChat({ ...base, timeoutMs: 5000, fetchImpl: async () => new Response(delta('a').repeat(10000) + done),
    [asyncDelivery]: (event, signal) => { if (event.type === 'delta') { count++; peak = Math.max(peak, getEventListeners(signal, 'abort').length); } } });
  assert.equal(count, 10000);
  assert.ok(peak <= 2, 'listener count: ' + peak);
});
