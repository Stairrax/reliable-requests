import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { HttpError, reliableRequest, streamLocalChat } from '../index.js';

const clients = [
  ['reliableRequest', (endpoint, options) => reliableRequest(endpoint, { retries: 0, ...options })],
  ['streamLocalChat', (endpoint, options) => streamLocalChat({
    endpoint, model: 'test', messages: [{ role: 'user', content: 'hello' }],
    onEvent() {}, retries: 0, ...options,
  })],
];

async function getError(promise) {
  let error;
  await assert.rejects(promise, value => {
    error = value;
    return value instanceof HttpError;
  });
  return error;
}

function pendingResponse(status = 503) {
  let cancels = 0;
  let resolveCancelled;
  const cancelled = new Promise(resolve => { resolveCancelled = resolve; });
  const response = new Response(new ReadableStream({
    cancel() {
      cancels++;
      resolveCancelled();
    },
  }), { status, headers: { 'Retry-After': '0' } });
  return { response, cancelled, count: () => cancels };
}

for (const [name, request] of clients) {
  test(name + ': releases an unread terminal HTTP response on a real socket', { timeout: 8000 }, async t => {
    let closed;
    const disconnected = new Promise(resolve => { closed = resolve; });
    const server = createServer((req, res) => {
      req.resume();
      res.on('close', () => closed(!res.writableEnded));
      res.writeHead(503, { 'Content-Type': 'text/plain', 'X-Diagnostic': 'available' });
      res.write('unfinished error');
    });
    t.after(() => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port;
    const error = await getError(request(endpoint, { errorBodyTimeoutMs: 40 }));
    assert.equal(error.status, 503);
    assert.equal(error.attempts, 1);
    assert.equal(error.response.headers.get('x-diagnostic'), 'available');
    assert.equal(await disconnected, true);
    assert.equal(error.response.bodyUsed, true);
    assert.equal(error.response.headers.get('x-diagnostic'), 'available');
  });

  test(name + ': explicit discard releases the body once', async () => {
    const pending = pendingResponse();
    const error = await getError(request('http://127.0.0.1', {
      fetchImpl: async () => pending.response, errorBodyTimeoutMs: 0,
    }));
    await error.discardBody();
    await error.discardBody();
    assert.equal(pending.count(), 1);
  });

  test(name + ': error body remains available with cleanup disabled', async () => {
    const pending = pendingResponse();
    const error = await getError(request('http://127.0.0.1', {
      fetchImpl: async () => pending.response, errorBodyTimeoutMs: 0,
    }));
    await sleep(70);
    assert.equal(pending.count(), 0);
    assert.equal(error.response.bodyUsed, false);
    await error.discardBody();
    assert.equal(pending.count(), 1);
  });

  test(name + ': an acquired reader is not cancelled by automatic cleanup', async () => {
    const pending = pendingResponse();
    const error = await getError(request('http://127.0.0.1', {
      fetchImpl: async () => pending.response, errorBodyTimeoutMs: 25,
    }));
    const reader = error.response.body.getReader();
    try {
      await sleep(80);
      assert.equal(pending.count(), 0);
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    assert.equal(pending.count(), 1);
  });

  test(name + ': error body can be read immediately', async () => {
    const error = await getError(request('http://127.0.0.1', {
      fetchImpl: async () => new Response('diagnostic', { status: 401 }),
    }));
    assert.equal(await error.response.text(), 'diagnostic');
  });

  test(name + ': retry discards intermediate error body even with cleanup disabled', async () => {
    const pending = pendingResponse();
    let calls = 0;
    const error = await getError(request('http://127.0.0.1', {
      retries: 1, errorBodyTimeoutMs: 0,
      fetchImpl: async () => {
        if (++calls === 1) return pending.response;
        assert.equal(pending.count(), 1);
        return new Response('terminal', { status: 401 });
      },
    }));
    assert.equal(calls, 2);
    assert.equal(await error.response.text(), 'terminal');
  });

  test(name + ': rejects invalid cleanup windows before starting transport', async () => {
    for (const value of [-1, 0.1, Infinity, NaN, 2147483648, '5', null]) {
      await assert.rejects(request('http://127.0.0.1', {
        errorBodyTimeoutMs: value,
        fetchImpl: async () => assert.fail('transport must not start'),
      }), RangeError);
    }
  });
}

test('default cleanup automatically cancels an abandoned error response', { timeout: 10000 }, async t => {
  const pending = pendingResponse();
  const error = await getError(reliableRequest('http://127.0.0.1', {
    retries: 0, fetchImpl: async () => pending.response,
  }));
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  try {
    await pending.cancelled;
    assert.equal(error.response.bodyUsed, true);
    assert.equal(pending.count(), 1);
  } finally {
    clearInterval(keepAlive);
  }
});

test('successful general responses are not subject to error cleanup', async () => {
  const pending = pendingResponse(200);
  const response = await reliableRequest('http://127.0.0.1', {
    errorBodyTimeoutMs: 20, fetchImpl: async () => pending.response,
  });
  await sleep(70);
  assert.equal(pending.count(), 0);
  await response.body.cancel();
});

test('manually constructed HttpError retains caller ownership by default', async () => {
  const pending = pendingResponse();
  const error = new HttpError(pending.response, 1);
  await sleep(70);
  assert.equal(pending.count(), 0);
  await error.discardBody();
});
