import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reliableRequest, streamLocalChat, RequestTimeoutError, StreamInterruptedError } from '../index.js';

const endpoint = 'http://127.0.0.1:1234';
const chat = options => streamLocalChat({
  endpoint, model: 'test', messages: [{ role: 'user', content: 'hello' }],
  onEvent() {}, ...options,
});

const complete = protocol => new Response(protocol === 'ollama'
  ? '{"done":true}\n'
  : 'data: [DONE]\n\n');

test('RR-04: invalid native-fetch URLs fail before retry classification', async () => {
  for (const input of ['http://[', 'http://', '/relative-in-node', 'http://user:pass@localhost']) {
    let calls = 0;
    await assert.rejects(reliableRequest(input, {
      retries: 5, timeoutMs: 2000,
      shouldRetryError() { calls++; return true; },
    }), TypeError);
    assert.equal(calls, 0);
  }
});

test('RR-04: native fetch retains valid non-HTTP URL support', async () => {
  assert.equal(await reliableRequest('data:text/plain,ok', {
    consume: response => response.text(),
  }), 'ok');
});

test('RR-04: custom transports retain relative URL resolution', async () => {
  assert.equal(await reliableRequest('/custom/path', {
    fetchImpl: async input => {
      assert.equal(input, '/custom/path');
      return new Response('ok');
    },
    consume: response => response.text(),
  }), 'ok');
});

for (const [name, request, response] of [
  ['reliableRequest', opts => reliableRequest(endpoint, opts), () => new Response('ok')],
  ['streamLocalChat', chat, () => complete('openai')],
]) {
  test(name + ': RR-05 only literal true enables transport retries', async () => {
    for (const decision of [1, 'yes', {}, false, undefined, Promise.resolve(true)]) {
      let calls = 0;
      const failure = new TypeError('network');
      await assert.rejects(request({
        retries: 1, timeoutMs: 3000,
        shouldRetryError: () => decision,
        fetchImpl: async () => {
          calls++;
          throw failure;
        },
      }), error => error === failure);
      assert.equal(calls, 1);
    }
    let calls = 0;
    await request({
      retries: 1, timeoutMs: 3000,
      shouldRetryError: () => true,
      fetchImpl: async () => {
        if (++calls === 1) throw new TypeError('network');
        return response();
      },
    });
    assert.equal(calls, 2);
  });
}

test('RR-07: custom stream-read timeout retains the original error without retry', async () => {
  const error = new RequestTimeoutError(500, 'upstream reader timeout');
  let calls = 0;
  let predicates = 0;
  await assert.rejects(chat({
    shouldRetryError() { predicates++; return true; },
    fetchImpl: async () => {
      calls++;
      return new Response(new ReadableStream({
        start(controller) { controller.error(error); },
      }));
    },
  }), value => value === error);
  assert.equal(calls, 1);
  assert.equal(predicates, 0);
});

for (const protocol of ['openai', 'ollama']) {
  test(protocol + ': omitted requestParams preserves the original body', async () => {
    await chat({
      protocol,
      fetchImpl: async (_, init) => {
        const expected = { model: 'test', messages: [{ role: 'user', content: 'hello' }], stream: true };
        if (protocol === 'openai') expected.n = 1;
        assert.deepEqual(JSON.parse(init.body), expected);
        return complete(protocol);
      },
    });
  });

  test(protocol + ': native generation options are serialized once and reused on retry', async () => {
    const params = protocol === 'openai'
      ? { temperature: 0.7, max_tokens: 512, stop: ['END'], logit_bias: { '123': -10 } }
      : { options: { temperature: 0.7, num_predict: 512, stop: ['END'] }, keep_alive: '5m' };
    const original = JSON.parse(JSON.stringify(params));
    const bodies = [];
    await chat({
      protocol, requestParams: params, retries: 1, timeoutMs: 5000,
      fetchImpl: async (_, init) => {
        bodies.push(init.body);
        if (bodies.length === 1) {
          if (protocol === 'openai') {
            params.temperature = 0.1;
            params.stop.push('CHANGED');
          } else {
            params.options.temperature = 0.1;
            params.options.stop.push('CHANGED');
          }
          return new Response('retry', { status: 503, headers: { 'Retry-After': '0' } });
        }
        return complete(protocol);
      },
    });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0], bodies[1]);
    const expected = { ...original, model: 'test', messages: [{ role: 'user', content: 'hello' }], stream: true };
    if (protocol === 'openai') expected.n = 1;
    assert.deepEqual(JSON.parse(bodies[0]), expected);
  });

  test(protocol + ': rejects reserved and unsupported top-level parameters before transport', async () => {
    const bad = [
      { model: 'other' }, { messages: [] }, { stream: false }, { n: 2 },
      { tools: [] }, { function_call: 'auto' }, { response_format: {} },
      { unknown: true }, JSON.parse('{"__proto__":{"stream":false}}'),
      protocol === 'openai' ? { options: {} } : { temperature: 0.7 },
    ];
    for (const requestParams of bad) {
      await assert.rejects(chat({
        protocol, requestParams,
        fetchImpl: async () => assert.fail('transport must not start'),
      }), TypeError);
    }
  });
}

test('RR-P5: rejects malformed or non-JSON generation parameters', async () => {
  const circular = {};
  circular.loop = circular;
  const cases = [
    ['openai', null], ['openai', []], ['openai', { temperature: Infinity }],
    ['openai', { max_tokens: '512' }], ['openai', { stop: [1] }],
    ['openai', { logit_bias: { a: 'bad' } }], ['ollama', { options: [] }],
    ['ollama', { options: { value: undefined } }], ['ollama', { options: circular }],
    ['ollama', { options: { value: () => 1 } }], ['ollama', { keep_alive: true }],
  ];
  for (const [protocol, requestParams] of cases) {
    await assert.rejects(chat({
      protocol, requestParams,
      fetchImpl: async () => assert.fail('transport must not start'),
    }), TypeError);
  }
});

test('RR-P3: non-streaming OpenAI JSON reports a useful diagnostic without changing retries', async () => {
  let calls = 0;
  const events = [];
  await assert.rejects(chat({
    retries: 1, timeoutMs: 5000,
    onEvent: event => events.push(event.type),
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'secret diagnostic body' } }] }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    },
  }), error => {
    assert.ok(error instanceof StreamInterruptedError);
    assert.match(error.message, /non-streaming JSON response/);
    assert.doesNotMatch(error.message, /secret diagnostic body/);
    return true;
  });
  assert.equal(calls, 2);
  assert.deepEqual(events, ['attempt', 'retry', 'attempt']);
});

test('RR-P3: valid SSE with a mislabeled JSON media type is still accepted', async () => {
  const result = await chat({
    fetchImpl: async () => new Response('data: [DONE]\n\n', {
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  assert.equal(result.attempts, 1);
});

test('RR-P3: Ollama JSON with a valid done marker is still accepted', async () => {
  const result = await chat({
    protocol: 'ollama',
    fetchImpl: async () => new Response('{"done":true}', {
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  assert.equal(result.attempts, 1);
});
