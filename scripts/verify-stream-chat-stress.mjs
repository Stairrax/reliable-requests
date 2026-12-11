import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { streamChat } from '../index.js';

if (typeof global.gc !== 'function') throw new Error('Run with node --expose-gc');
const base = { endpoint: 'http://127.0.0.1:11434', protocol: 'ollama', model: 'fixture', messages: [], retries: 0, timeoutMs: 60000 };
const encoder = new TextEncoder();
const bytes = encoder.encode('{"message":{"content":"x"}}\n'.repeat(1000));
const doneBytes = encoder.encode('{"done":true}\n');
const end = { done: true, value: undefined };
const reason = Object.freeze(new Error('stress cancel'));
const snapshot = () => {
  global.gc();
  const { heapUsed, rss } = process.memoryUsage();
  return { heapUsed, rss };
};
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

{
  let chunks = 0;
  let count = 0;
  const samples = [{ count, ...snapshot() }];
  const start = performance.now();
  const body = new ReadableStream({ pull(c) {
    if (chunks++ < 1000) c.enqueue(bytes);
    else { c.enqueue(doneBytes); c.close(); }
  } }, { highWaterMark: 0 });
  for await (const event of streamChat({ ...base, fetchImpl: async () => new Response(body) })) {
    if (event.type === 'delta' && ++count % 250000 === 0) samples.push({ count, ...snapshot() });
  }
  assert.equal(count, 1000000);
  assert.equal(body.locked, false);
  console.log(JSON.stringify({ scenario: 'million-events', count, elapsedMs: performance.now() - start, samples }));
}

{
  const samples = [{ count: 0, ...snapshot() }];
  const caller = new AbortController();
  const start = performance.now();
  for (let i = 1; i <= 10000; i++) {
    const gate = deferred();
    const it = streamChat({ ...base, signal: caller.signal, fetchImpl: () => { gate.resolve(); return new Promise(() => {}); } });
    assert.equal((await it.next()).value.type, 'attempt');
    await gate.promise;
    const pending = it.next();
    assert.deepEqual(await it.return(), end);
    assert.deepEqual(await pending, end);
    assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    if (i % 2500 === 0) samples.push({ count: i, ...snapshot() });
  }
  console.log(JSON.stringify({ scenario: 'start-return-cycles', count: 10000, elapsedMs: performance.now() - start, samples }));
}

{
  const caller = new AbortController();
  const gates = Array.from({ length: 150 }, deferred);
  const iterators = gates.map(gate => streamChat({ ...base, signal: caller.signal, fetchImpl: () => { gate.resolve(); return new Promise(() => {}); } }));
  await Promise.all(iterators.map(it => it.next()));
  await Promise.all(gates.map(gate => gate.promise));
  const pending = iterators.map(it => it.next().then(() => assert.fail('resolved'), e => assert.equal(e, reason)));
  const before = getEventListeners(caller.signal, 'abort').length;
  const start = performance.now();
  caller.abort(reason);
  await Promise.all(pending);
  const after = getEventListeners(caller.signal, 'abort').length;
  assert.equal(before, 150);
  assert.equal(after, 0);
  assert.deepEqual(await Promise.all(iterators.map(it => it.next())), Array.from({ length: 150 }, () => end));
  console.log(JSON.stringify({ scenario: 'mass-cancel', count: 150, listenersBefore: before, listenersAfter: after, elapsedMs: performance.now() - start }));
}
