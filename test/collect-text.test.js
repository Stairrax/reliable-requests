import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectText, RequestTimeoutError, StreamTimeoutError, StreamInterruptedError, HttpError } from '../index.js';

const endpoint = 'http://127.0.0.1:1234';
const encoder = new TextEncoder();
const run = options => collectText({
  endpoint, model: 'fixture', messages: [{ role: 'user', content: 'hello' }],
  ...options,
});

const frame = (protocol, text) => protocol === 'ollama'
  ? JSON.stringify({ message: { content: text } }) + '\n'
  : 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';

const done = protocol => protocol === 'ollama' ? '{"done":true}\n' : 'data: [DONE]\n\n';

for (const protocol of ['openai', 'ollama']) {
  test(protocol + ': collectText returns concatenated final text', async () => {
    const text = await run({
      protocol, fetchImpl: async () => new Response(frame(protocol, 'Привет ') + frame(protocol, '🌍') + done(protocol)),
    });
    assert.equal(text, 'Привет 🌍');
  });

  test(protocol + ': collectText accepts empty completion', async () => {
    assert.equal(await run({ protocol, fetchImpl: async () => new Response(done(protocol)) }), '');
  });

  test(protocol + ': collectText discards every interrupted generation', async () => {
    let calls = 0;
    const text = await run({
      protocol, retries: 2, timeoutMs: 5000,
      fetchImpl: async () => {
        calls++;
        return new Response(frame(protocol, 'attempt ' + calls) + (calls === 3 ? done(protocol) : ''));
      },
    });
    assert.equal(calls, 3);
    assert.equal(text, 'attempt 3');
  });

  test(protocol + ': collectText resets to empty on a successful empty retry', async () => {
    let calls = 0;
    const text = await run({
      protocol, retries: 1, timeoutMs: 3000,
      fetchImpl: async () => new Response(++calls === 1 ? frame(protocol, 'stale') : done(protocol)),
    });
    assert.equal(calls, 2);
    assert.equal(text, '');
  });

  test(protocol + ': collectText rejects incomplete output instead of returning partial text', async () => {
    await assert.rejects(run({
      protocol, retries: 0,
      fetchImpl: async () => new Response(frame(protocol, 'partial')),
    }), StreamInterruptedError);
  });
}

test('collectText preserves arbitrary abort reasons, including frozen errors', async () => {
  for (const reason of [null, 0, 'cancel', Object.freeze(new Error('frozen')), new TypeError('cancel')]) {
    const controller = new AbortController();
    controller.abort(reason);
    const result = await run({
      signal: controller.signal,
      fetchImpl: async () => assert.fail('transport must not start'),
    }).then(() => ({ resolved: true }), error => ({ resolved: false, error }));
    assert.equal(result.resolved, false);
    assert.equal(result.error, reason);
  }
});

test('collectText preserves cancellation during reading and releases the reader', async () => {
  const controller = new AbortController();
  const reason = Object.freeze(new Error('cancel during body'));
  let cancels = 0;
  let timeout;
  try {
    await assert.rejects(run({
      signal: controller.signal, timeoutMs: 3000,
      fetchImpl: async () => new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(encoder.encode(frame('openai', 'partial')));
          timeout = setTimeout(() => controller.abort(reason), 30);
        },
        cancel() { cancels++; },
      })),
    }), error => error === reason);
    assert.equal(cancels, 1);
  } finally {
    clearTimeout(timeout);
  }
});

test('collectText preserves frozen transport error identity', async () => {
  const reason = Object.freeze(new Error('transport failed'));
  await assert.rejects(run({ fetchImpl: async () => { throw reason; } }), error => error === reason);
});

test('collectText rejects with RequestTimeoutError when the total deadline expires', async () => {
  await assert.rejects(run({
    timeoutMs: 40,
    fetchImpl: async () => new Promise(() => {}),
  }), error => error instanceof RequestTimeoutError && error.timeoutMs === 40);
});

test('collectText preserves first-text timeout', async () => {
  await assert.rejects(run({
    timeoutMs: 2000, firstTextTimeoutMs: 30,
    fetchImpl: async () => new Promise(() => {}),
  }), error => error instanceof StreamTimeoutError && error.phase === 'first-text');
});

test('collectText preserves idle timeout after partial text', async () => {
  let cancels = 0;
  await assert.rejects(run({
    timeoutMs: 3000, idleTimeoutMs: 50,
    fetchImpl: async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(encoder.encode(frame('openai', 'partial'))); },
      cancel() { cancels++; },
    })),
  }), error => error instanceof StreamTimeoutError && error.phase === 'idle');
  assert.equal(cancels, 1);
});

test('collectText retains HTTP error body ownership and class', async () => {
  let captured;
  await assert.rejects(run({
    retries: 0, fetchImpl: async () => new Response('diagnostic', { status: 401 }),
  }), error => {
    captured = error;
    return error instanceof HttpError && error.status === 401;
  });
  assert.equal(await captured.response.text(), 'diagnostic');
});

test('collectText returns length-limited successful text without metadata', async () => {
  const body = frame('openai', 'truncated') + 'data: {"choices":[{"finish_reason":"length"}]}\n\n' + done('openai');
  assert.equal(await run({ fetchImpl: async () => new Response(body) }), 'truncated');
});

test('collectText rejects an explicit onEvent callback before transport', async () => {
  await assert.rejects(run({
    onEvent() {}, fetchImpl: async () => assert.fail('transport must not start'),
  }), { name: 'TypeError', message: /onEvent/ });
});
