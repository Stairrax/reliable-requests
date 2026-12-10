import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reliableRequest, streamLocalChat, RequestTimeoutError, StreamTimeoutError } from '../index.js';

const endpoint = 'http://127.0.0.1:1234';
const chat = options => streamLocalChat({
  endpoint,
  model: 'test',
  messages: [{ role: 'user', content: 'hello' }],
  onEvent() {},
  ...options,
});

const clients = [
  ['reliableRequest', options => reliableRequest(endpoint, options)],
  ['streamLocalChat', chat],
];

async function expectReason(pending, reason) {
  const result = await pending.then(
    () => ({ resolved: true }),
    error => ({ resolved: false, error }),
  );
  assert.equal(result.resolved, false);
  assert.equal(result.error, reason);
}

for (const [name, request] of clients) {
  test(name + ': pre-aborted requests preserve the exact reason', async () => {
    for (const reason of [new Error('stop'), new TypeError('cancel'), null, 0, 'cancel', false]) {
      const controller = new AbortController();
      controller.abort(reason);
      await expectReason(request({
        signal: controller.signal,
        fetchImpl: async () => assert.fail('transport must not start'),
      }), reason);
    }
  });

  test(name + ': default abort preserves the platform AbortError', async () => {
    const controller = new AbortController();
    controller.abort();
    assert.equal(controller.signal.reason.name, 'AbortError');
    await expectReason(request({
      signal: controller.signal,
      fetchImpl: async () => assert.fail('transport must not start'),
    }), controller.signal.reason);
  });

  test(name + ': cancellation during fetch is terminal even with retryable reasons', async () => {
    for (const reason of [new TypeError('cancel'), new RequestTimeoutError(123, 'caller reason'), null]) {
      const controller = new AbortController();
      let calls = 0;
      let predicates = 0;
      let transportSignal;
      const pending = request({
        signal: controller.signal,
        timeoutMs: 2000,
        retries: 2,
        shouldRetryError() { predicates++; return true; },
        fetchImpl: async (_, init) => {
          calls++;
          transportSignal = init.signal;
          return new Promise(() => {});
        },
      });
      controller.abort(reason);
      await expectReason(pending, reason);
      assert.equal(calls, 1);
      assert.equal(predicates, 0);
      assert.equal(transportSignal.reason, reason);
    }
  });

  test(name + ': abort during retry backoff preserves reason without another fetch', async () => {
    const controller = new AbortController();
    const reason = new TypeError('cancel during delay');
    let calls = 0;
    let timer;
    try {
      await expectReason(request({
        signal: controller.signal,
        timeoutMs: 5000,
        retries: 2,
        fetchImpl: async () => {
          calls++;
          timer = setTimeout(() => controller.abort(reason), 25);
          return new Response('retry', { status: 503, headers: { 'Retry-After': '1' } });
        },
      }), reason);
      assert.equal(calls, 1);
    } finally {
      clearTimeout(timer);
    }
  });
}

test('stream cancellation after first delta preserves reason and emits no retry or reset', async () => {
  const controller = new AbortController();
  const reason = new TypeError('cancel after text');
  const events = [];
  let calls = 0;
  let cancelled = 0;
  const encoder = new TextEncoder();
  const pending = chat({
    signal: controller.signal,
    timeoutMs: 3000,
    onEvent(event) {
      events.push(event.type);
      if (event.type === 'delta') controller.abort(reason);
    },
    fetchImpl: async () => {
      calls++;
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
        },
        cancel() { cancelled++; },
      }));
    },
  });
  await expectReason(pending, reason);
  assert.deepEqual(events, ['attempt', 'delta']);
  assert.equal(calls, 1);
  assert.equal(cancelled, 1);
});

test('stream phase timeout keeps its own error type', async () => {
  await assert.rejects(chat({
    firstTextTimeoutMs: 30,
    timeoutMs: 2000,
    fetchImpl: async () => new Promise(() => {}),
  }), error => error instanceof StreamTimeoutError && error.phase === 'first-text');
});

test('total deadline retains RequestTimeoutError', async () => {
  for (const [, request] of clients) {
    await assert.rejects(request({
      timeoutMs: 30,
      fetchImpl: async () => new Promise(() => {}),
    }), error => error instanceof RequestTimeoutError && error.timeoutMs === 30);
  }
});

for (const [protocol, path, body] of [
  ['openai', '/proxy/v1/chat/completions', 'data: [DONE]\n\n'],
  ['ollama', '/proxy/api/chat', '{"done":true}\n'],
]) {
  test(protocol + ': endpoint query is preserved with exact encoding and duplicate keys', async () => {
    const query = '?tag=a%2Bb&tag=two&empty=&escaped=%23';
    const original = new URL(endpoint + '/proxy' + query);
    let received;
    await chat({
      endpoint: original,
      protocol,
      retries: 0,
      fetchImpl: async url => {
        received = new URL(url);
        return new Response(body);
      },
    });
    assert.equal(received.pathname, path);
    assert.equal(received.search, query);
    assert.equal(original.pathname, '/proxy');
    assert.equal(original.search, query);
  });

  test(protocol + ': rejects fragments before fetch including an empty fragment', async () => {
    for (const fragment of ['#section', '#']) {
      await assert.rejects(chat({
        endpoint: endpoint + '/proxy?x=1' + fragment,
        protocol,
        fetchImpl: async () => assert.fail('transport must not start'),
      }), { name: 'TypeError', message: /fragment/ });
    }
  });
}

test('openai endpoint with /v1 retains query without duplicating version path', async () => {
  await chat({
    endpoint: endpoint + '/v1?api-version=2026',
    fetchImpl: async url => {
      assert.equal(String(url), endpoint + '/v1/chat/completions?api-version=2026');
      return new Response('data: [DONE]\n\n');
    },
  });
});

test('RR-07 audit scenario: oversized Retry-After retains specific delay diagnostic', async () => {
  let calls = 0;
  const events = [];
  await assert.rejects(chat({
    retries: 2,
    timeoutMs: 1000,
    onEvent: event => events.push(event.type),
    fetchImpl: async () => {
      calls++;
      return new Response('rate limit', { status: 429, headers: { 'Retry-After': '60' } });
    },
  }), error => {
    assert.ok(error instanceof RequestTimeoutError);
    assert.equal(error.timeoutMs, 1000);
    assert.match(error.message, /Retry delay cannot fit/);
    return true;
  });
  assert.equal(calls, 1);
  assert.deepEqual(events, ['attempt']);
});

test('RR-07 characterization: custom transport timeout message is replaced by stream timeout message', async () => {
  const original = new RequestTimeoutError(123, 'Specific upstream timeout diagnosis');
  let calls = 0;
  await assert.rejects(chat({
    retries: 2,
    timeoutMs: 1000,
    fetchImpl: async () => {
      calls++;
      throw original;
    },
  }), error => {
    assert.ok(error instanceof RequestTimeoutError);
    assert.notEqual(error, original);
    assert.equal(error.timeoutMs, 1000);
    assert.equal(error.message, 'Request exceeded the 1000 ms total timeout');
    return true;
  });
  assert.equal(calls, 1);
});
