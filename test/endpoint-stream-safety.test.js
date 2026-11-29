import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { parseEndpoint, isLoopback } from '../src/endpoint.js';
import { streamLocalChat, InvalidStreamEventError, ModelRedirectError } from '../src/local-chat.js';
import { reliableRequest, RequestTimeoutError } from '../src/index.js';

const opts = { endpoint: 'http://localhost:1234', model: 'test', messages: [], onEvent() {}, retries: 1 };
const sse = event => 'data: ' + JSON.stringify(event) + '\n\n';
const done = 'data: [DONE]\n\n';

test('loopback classification checks normalized IP addresses and HTTP schemes', async () => {
  for (const url of ['http://localhost', 'https://LOCALHOST', 'http://127.0.0.1', 'http://127.255.255.255', 'http://[::1]']) {
    assert.equal(isLoopback(parseEndpoint(url)), true, url);
  }
  for (const url of ['http://127.example.test', 'http://127.0.0.1.example.test', 'http://128.0.0.1', 'http://localhost.example.test', 'http://[::ffff:127.0.0.1]']) {
    assert.equal(isLoopback(parseEndpoint(url)), false, url);
    await assert.rejects(streamLocalChat({ ...opts, endpoint: url, fetchImpl: () => assert.fail('unexpected fetch') }), /allowRemoteRetries/);
  }
  for (const endpoint of ['ftp://localhost', 'file:///tmp/model', 'http://user:pass@localhost']) {
    await assert.rejects(streamLocalChat({ ...opts, endpoint, retries: 0, allowRemoteRetries: true, fetchImpl: () => assert.fail('unexpected fetch') }), TypeError);
  }
});

test('model redirect policy is enforced without changing normal request options', async () => {
  let calls = 0;
  await assert.rejects(streamLocalChat({ ...opts, fetchImpl: async (_, init) => {
    calls++;
    assert.equal(init.redirect, 'manual');
    return new Response('', { status: 307, headers: { location: 'http://localhost:9999' } });
  } }), ModelRedirectError);
  assert.equal(calls, 1);
  await reliableRequest('http://localhost', { redirect: 'manual', fetchImpl: async (_, init) => {
    assert.equal(init.redirect, 'manual');
    return new Response('ok');
  } });
});

test('real HTTP redirects never forward model messages to a second server', async () => {
  let received = 0, sourceCalls = 0;
  const target = createServer((req, res) => { received++; req.resume(); res.end(done); });
  const source = createServer((req, res) => {
    sourceCalls++;
    req.resume();
    res.writeHead(307, { location: 'http://127.0.0.1:' + target.address().port + '/destination' });
    res.end();
  });
  try {
    target.listen(0, '127.0.0.1');
    source.listen(0, '127.0.0.1');
    await Promise.all([once(target, 'listening'), once(source, 'listening')]);
    await assert.rejects(streamLocalChat({ ...opts, endpoint: 'http://127.0.0.1:' + source.address().port,
      messages: [{ role: 'user', content: 'synthetic test' }], timeoutMs: 5000,
      shouldRetryError: () => assert.fail('redirect must not reach the transport classifier') }), ModelRedirectError);
    assert.equal(sourceCalls, 1);
    assert.equal(received, 0);
  } finally {
    for (const server of [source, target]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});

test('invalid known event fields reject without retries even with a valid completion marker', async () => {
  for (const [protocol, event] of [
    ['openai', { choices: {} }],
    ['openai', { choices: [null] }],
    ['openai', { choices: [{ delta: 42 }] }],
    ['openai', { choices: [{ delta: { content: 42 } }] }],
    ['openai', { choices: [{ finish_reason: false }] }],
    ['openai', { choices: [{ delta: { tool_calls: {} } }] }],
    ['ollama', { message: { content: 42 }, done: true }],
    ['ollama', { message: [] }],
    ['ollama', { done: 'true' }],
    ['ollama', { done_reason: 42 }],
  ]) {
    let calls = 0, classified = 0;
    await assert.rejects(streamLocalChat({ ...opts, protocol,
      shouldRetryError: () => { classified++; return true; },
      fetchImpl: async () => {
        calls++;
        return new Response(protocol === 'openai' ? sse(event) + done : JSON.stringify(event) + '\n{"done":true}\n');
      },
    }), InvalidStreamEventError);
    assert.equal(calls, 1);
    assert.equal(classified, 0);
  }
});

test('metadata, empty choices and nullable optional fields remain compatible', async () => {
  for (const [protocol, text] of [
    ['openai', sse({ usage: { total_tokens: 12 }, choices: [] }) +
      sse({ choices: [{ delta: { role: 'assistant', content: null }, finish_reason: null }] }) +
      sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + done],
    ['ollama', '{"message":{"role":"assistant","content":null},"done":false}\n' +
      '{"message":{"content":"ok"},"done":true,"done_reason":"stop","total_duration":10}\n'],
  ]) {
    let output = '';
    const result = await streamLocalChat({ ...opts, protocol, fetchImpl: async () => new Response(text),
      onEvent(event) { if (event.type === 'delta') output += event.text; } });
    assert.equal(output, 'ok');
    assert.equal(result.finishReason, 'stop');
  }
});

test('deadline prevents subsequent deltas in a synchronously processed network chunk', async () => {
  const events = [];
  let calls = 0;
  for (const protocol of ['openai', 'ollama']) {
    events.length = 0;
    calls = 0;
    const text = protocol === 'openai' ? sse({ choices: [{ delta: { content: 'x' } }] }).repeat(50) + done :
      '{"message":{"content":"x"},"done":false}\n'.repeat(50) + '{"done":true}\n';
    await assert.rejects(streamLocalChat({ ...opts, protocol, timeoutMs: 100,
      fetchImpl: async () => { calls++; return new Response(text); },
      onEvent(event) {
        events.push(event.type);
        if (event.type === 'delta') {
          const end = performance.now() + 120;
          while (performance.now() < end) {}
        }
      },
    }), RequestTimeoutError);
    assert.deepEqual(events, ['attempt', 'delta']);
    assert.equal(calls, 1);
  }
});

test('OpenAI requests one generation and rejects ambiguous choices without retrying', async () => {
  const first = { index: 0, delta: { content: 'first' } };
  const second = { index: 1, delta: { content: 'second' } };
  for (const response of [
    sse({ choices: [first, second] }) + done,
    sse({ choices: [second] }) + done,
    sse({ choices: [first] }) + sse({ choices: [second] }) + done,
    sse({ choices: [{ ...first, index: '0' }] }) + done,
  ]) {
    let calls = 0;
    const events = [];
    await assert.rejects(streamLocalChat({
      ...opts, retries: 2,
      shouldRetryError: () => assert.fail('protocol errors must not be classified'),
      onEvent: event => events.push(event.type),
      fetchImpl: async (_, init) => {
        calls++;
        assert.equal(JSON.parse(init.body).n, 1);
        return new Response(response);
      },
    }), InvalidStreamEventError);
    assert.equal(calls, 1);
    assert.ok(!events.includes('done') && !events.includes('retry'));
  }
  let output = '';
  await streamLocalChat({
    ...opts, onEvent: event => { if (event.type === 'delta') output += event.text; },
    fetchImpl: async (_, init) => {
      assert.equal(JSON.parse(init.body).n, 1);
      return new Response(sse({ choices: [first] }) + sse({ choices: [] }) +
        sse({ choices: [{ delta: { content: ' ok' } }] }) + done);
    },
  });
  assert.equal(output, 'first ok');
});

test('observable redirects are terminal for both protocols even with custom retry policy', async () => {
  for (const protocol of ['openai', 'ollama']) {
    for (const response of [
      ...[301, 302, 303, 307, 308].map(status => new Response('', { status })),
      { type: 'opaqueredirect', status: 0, redirected: false },
      { type: 'basic', status: 200, redirected: true },
    ]) {
      let calls = 0;
      const events = [];
      await assert.rejects(streamLocalChat({
        ...opts, protocol,
        onEvent: event => events.push(event.type),
        shouldRetryError: () => assert.fail('redirect must not reach retry policy'),
        fetchImpl: async (_, init) => {
          calls++;
          assert.equal(init.redirect, 'manual');
          if (protocol === 'ollama') assert.equal('n' in JSON.parse(init.body), false);
          return response;
        },
      }), error => error instanceof ModelRedirectError && error.code === 'MODEL_REDIRECT');
      assert.equal(calls, 1);
      assert.deepEqual(events, ['attempt']);
    }
  }
});
