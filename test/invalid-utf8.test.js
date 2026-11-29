import test from 'node:test';
import assert from 'node:assert/strict';
import { streamLocalChat, InvalidStreamEventError, StreamInterruptedError } from '../src/local-chat.js';

function textEvent(protocol, text) {
  return protocol === 'openai'
    ? 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
    : JSON.stringify({ message: { content: text }, done: false }) + '\n';
}

function completion(protocol) {
  return protocol === 'openai' ? 'data: [DONE]\n\n' : '{"done":true}\n';
}

function interruptedResponse(protocol, partial = false) {
  const prefix = protocol === 'openai'
    ? 'data: {"choices":[{"delta":{"content":"'
    : '{"message":{"content":"';
  return new Response(Buffer.concat([
    Buffer.from((partial ? textEvent(protocol, 'old answer') : '') + prefix),
    Buffer.from([0xf0, 0x9f, 0x8c]),
  ]));
}

for (const protocol of ['openai', 'ollama']) {
  test(`${protocol}: malformed UTF-8 inside text fails without retry`, async () => {
    const prefix = protocol === 'openai'
      ? 'data: {"choices":[{"delta":{"content":"'
      : '{"message":{"content":"';
    const chunks = [Buffer.from(prefix), Buffer.from([0xc3]), Buffer.from([0x28])];
    let calls = 0;
    let policyCalls = 0;
    let cancelled = false;
    const events = [];
    await assert.rejects(streamLocalChat({
      endpoint: 'http://127.0.0.1:1234', protocol,
      model: 'test', messages: [], retries: 2, timeoutMs: 2000,
      onEvent: event => events.push(event.type),
      shouldRetryError() { policyCalls++; return true; },
      fetchImpl: async () => {
        calls++;
        return new Response(new ReadableStream({
          pull(controller) {
            if (chunks.length) controller.enqueue(chunks.shift());
          },
          cancel() { cancelled = true; },
        }));
      },
    }), error => error instanceof InvalidStreamEventError && error.field === 'UTF-8');
    assert.equal(calls, 1);
    assert.equal(policyCalls, 0);
    assert.equal(cancelled, true);
    assert.deepEqual(events, ['attempt']);
  });

  for (const partial of [false, true]) {
    test(`${protocol}: incomplete UTF-8 at EOF retries ${partial ? 'with' : 'without'} a reset`, async () => {
      let calls = 0;
      let visible = '';
      const events = [];
      const result = await streamLocalChat({
        endpoint: 'http://127.0.0.1:1234', protocol,
        model: 'test', messages: [], retries: 1, timeoutMs: 5000,
        fetchImpl: async () => ++calls === 1
          ? interruptedResponse(protocol, partial)
          : new Response(textEvent(protocol, 'fresh 🌍') + completion(protocol)),
        onEvent(event) {
          events.push(event);
          if (event.type === 'delta') visible += event.text;
          if (event.type === 'reset') visible = '';
        },
      });
      assert.equal(calls, 2);
      assert.deepEqual(result, { attempts: 2 });
      assert.equal(visible, 'fresh 🌍');
      assert.deepEqual(events.map(event => event.type), partial
        ? ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']
        : ['attempt', 'retry', 'attempt', 'delta', 'done']);
      const retry = events.find(event => event.type === 'retry');
      assert.ok(retry.error instanceof StreamInterruptedError);
      assert.equal(retry.partial, partial);
    });
  }

  for (const retries of [0, 1]) {
    test(`${protocol}: incomplete UTF-8 respects retry budget ${retries}`, async () => {
      let calls = 0;
      const events = [];
      await assert.rejects(streamLocalChat({
        endpoint: 'http://127.0.0.1:1234', protocol,
        model: 'test', messages: [], retries, timeoutMs: 5000,
        fetchImpl: async () => { calls++; return interruptedResponse(protocol); },
        onEvent: event => events.push(event.type),
      }), StreamInterruptedError);
      assert.equal(calls, retries + 1);
      assert.equal(events.filter(type => type === 'retry').length, retries);
      assert.ok(!events.includes('done'));
    });
  }
}
