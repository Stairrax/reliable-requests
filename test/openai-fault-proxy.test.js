import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createOneShotLocalFaultProxy } from '../examples/local-fault-proxy.mjs';
import { streamLocalChat } from '../src/local-chat.js';

async function withUpstream(handler, run) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run('http://127.0.0.1:' + server.address().port + '/v1');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('OpenAI-compatible proxy cuts TCP after a fragmented SSE event and restarts', { timeout: 10000 }, async () => {
  const requests = [];
  await withUpstream(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    requests.push({ path: req.url, body: JSON.parse(Buffer.concat(parts).toString()) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (requests.length === 1) {
      res.write(': heartbeat\r\n\r\ndata: {"choices":[\r\n');
      res.write('data: {"delta":{"content":"DISCARD ME"}}]}\r\n\r\n');
    } else {
      res.end('data: {"choices":[{"delta":{"content":"NEW ANSWER"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }
  }, async upstream => {
    const proxy = await createOneShotLocalFaultProxy({ protocol: 'openai', upstream });
    let visible = '';
    const events = [];
    try {
      const result = await streamLocalChat({
        endpoint: proxy.endpoint, model: 'fake-model', messages: [],
        headers: { 'x-rr-test-token': proxy.token }, timeoutMs: 5000, retries: 1,
        onEvent(e) {
          events.push(e.type);
          if (e.type === 'delta') visible += e.text;
          if (e.type === 'reset') visible = '';
        },
      });
      assert.deepEqual(result, { attempts: 2, finishReason: 'stop' });
      assert.equal(visible, 'NEW ANSWER');
      assert.deepEqual(events, ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']);
      assert.deepEqual(proxy.snapshot(), { requests: 2, forcedCuts: 1, forwardedTextEvents: 1 });
      assert.equal(requests.length, 2);
      for (const request of requests) {
        assert.equal(request.path, '/v1/chat/completions');
        assert.deepEqual(request.body, { model: 'fake-model', messages: [], stream: true, n: 1 });
      }
    } finally {
      await proxy.close();
    }
  });
});

test('OpenAI-compatible fault proxy is loopback-only and authenticated', async () => {
  for (const upstream of ['https://127.0.0.1:1234/v1', 'http://example.test/v1', 'http://127.0.0.1:1234/other']) {
    await assert.rejects(createOneShotLocalFaultProxy({ protocol: 'openai', upstream }), TypeError);
  }
  await withUpstream((_, res) => res.end('unexpected'), async upstream => {
    const proxy = await createOneShotLocalFaultProxy({ protocol: 'openai', upstream });
    try {
      const body = JSON.stringify({ model: 'm', messages: [], stream: true });
      const url = proxy.endpoint + '/v1/chat/completions';
      const headers = { 'content-type': 'application/json' };
      assert.equal((await fetch(url, { method: 'POST', headers, body })).status, 403);
      assert.equal((await fetch(url, {
        method: 'POST', headers: { ...headers, origin: 'https://example.test', 'x-rr-test-token': proxy.token }, body,
      })).status, 403);
      assert.equal(proxy.snapshot().requests, 0);
    } finally {
      await proxy.close();
    }
  });
});
