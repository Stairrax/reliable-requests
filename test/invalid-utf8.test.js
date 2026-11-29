import test from 'node:test';
import assert from 'node:assert/strict';
import { streamLocalChat, InvalidStreamEventError } from '../src/local-chat.js';

for (const protocol of ['openai', 'ollama']) {
  for (const truncated of [false, true]) {
    test(`${protocol}: invalid UTF-8 ${truncated ? 'at EOF' : 'inside text'} fails without retry`, async () => {
      const prefix = protocol === 'openai'
        ? 'data: {"choices":[{"delta":{"content":"'
        : '{"message":{"content":"';
      const suffix = protocol === 'openai'
        ? '"}}]}\n\ndata: [DONE]\n\n'
        : '"},"done":true}\n';
      const chunks = [
        Buffer.from(prefix),
        Buffer.from([0xc3]),
        ...(truncated ? [] : [Buffer.concat([Buffer.from([0x28]), Buffer.from(suffix)])]),
      ];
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
              else if (truncated) controller.close();
            },
            cancel() { cancelled = true; },
          }));
        },
      }), error => error instanceof InvalidStreamEventError && error.field === 'UTF-8');
      assert.equal(calls, 1);
      assert.equal(policyCalls, 0);
      assert.deepEqual(events, ['attempt']);
      if (!truncated) assert.equal(cancelled, true);
    });
  }
}
