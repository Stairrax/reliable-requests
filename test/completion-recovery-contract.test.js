import test from 'node:test';
import assert from 'node:assert/strict';
import { streamLocalChat, StreamInterruptedError } from '../src/local-chat.js';

const defaults = { endpoint: 'http://127.0.0.1:1234', model: 'test', messages: [], retries: 0 };
const event = choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n';
const delta = text => event({ delta: { content: text } });
const reason = event({ delta: {}, finish_reason: 'stop' });
const done = 'data: [DONE]\n\n';

test('finish_reason does not turn EOF into a successful OpenAI completion', async () => {
  for (const ending of ['', 'data: [DONE]', 'data: [DONE]\n']) {
    const events = [];
    await assert.rejects(streamLocalChat({
      ...defaults,
      fetchImpl: async () => new Response(delta('old') + reason + ending),
      onEvent: e => events.push(e.type),
    }), StreamInterruptedError);
    assert.deepEqual(events, ['attempt', 'delta']);
  }
});

test('finish reason and text do not leak across restarted generations', async () => {
  let calls = 0;
  let visible = '';
  const sequence = [];
  const result = await streamLocalChat({
    ...defaults, retries: 1,
    fetchImpl: async () => new Response(++calls === 1 ? delta('old') + reason : delta('new') + done),
    onEvent(e) {
      sequence.push([e.type, e.attempt]);
      if (e.type === 'delta') visible += e.text;
      if (e.type === 'reset') visible = '';
      if (e.type === 'retry') assert.equal(e.partial, true);
    },
  });
  assert.deepEqual(result, { attempts: 2 });
  assert.equal(visible, 'new');
  assert.deepEqual(sequence, [
    ['attempt', 1], ['delta', 1], ['retry', 1], ['reset', 2],
    ['attempt', 2], ['delta', 2], ['done', 2],
  ]);
});

test('a retry without visible text does not emit reset', async () => {
  let calls = 0;
  const events = [];
  await streamLocalChat({
    ...defaults, retries: 1,
    fetchImpl: async () => new Response(++calls === 1 ? reason : done),
    onEvent: e => events.push(e),
  });
  assert.deepEqual(events.map(e => e.type), ['attempt', 'retry', 'attempt', 'done']);
  assert.equal(events[1].partial, false);
});

test('Ollama done_reason without done true is interrupted', async () => {
  const events = [];
  await assert.rejects(streamLocalChat({
    ...defaults, protocol: 'ollama',
    fetchImpl: async () => new Response('{"message":{"content":"old"},"done_reason":"stop","done":false}\n'),
    onEvent: e => events.push(e.type),
  }), StreamInterruptedError);
  assert.deepEqual(events, ['attempt', 'delta']);
});

test('model error events after text fail without retry, even with a permissive transport policy', async () => {
  for (const [protocol, response] of [
    ['openai', delta('partial') + 'data: {"error":{"message":"server error"}}\n\n'],
    ['ollama', '{"message":{"content":"partial"},"done":false}\n{"error":"server error"}\n'],
  ]) {
    let calls = 0;
    let classified = 0;
    const events = [];
    await assert.rejects(streamLocalChat({
      ...defaults, protocol, retries: 2,
      fetchImpl: async () => { calls++; return new Response(response); },
      shouldRetryError: () => { classified++; return true; },
      onEvent: e => events.push(e.type),
    }), /server error/);
    assert.equal(calls, 1);
    assert.equal(classified, 0);
    assert.deepEqual(events, ['attempt', 'delta']);
  }
});

test('reset callback failure prevents the next request', async () => {
  let calls = 0;
  const failure = new TypeError('reset failed');
  const events = [];
  await assert.rejects(streamLocalChat({
    ...defaults, retries: 2,
    fetchImpl: async () => { calls++; return new Response(delta('partial')); },
    onEvent(e) {
      events.push(e.type);
      if (e.type === 'reset') throw failure;
    },
  }), error => error === failure);
  assert.equal(calls, 1);
  assert.deepEqual(events, ['attempt', 'delta', 'retry', 'reset']);
});

test('caller cancellation from a delta suppresses subsequent events in the same chunk', async () => {
  const controller = new AbortController();
  const events = [];
  let calls = 0;
  await assert.rejects(streamLocalChat({
    ...defaults, retries: 2, signal: controller.signal,
    fetchImpl: async () => { calls++; return new Response(delta('one') + delta('two') + done); },
    onEvent(e) {
      events.push(e.type);
      if (e.type === 'delta') controller.abort();
    },
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.deepEqual(events, ['attempt', 'delta']);
});
