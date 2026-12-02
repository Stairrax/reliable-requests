import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { createOneShotModelFaultProxy } from '../examples/model-fault-proxy.mjs';

import { streamLocalChat } from '../src/local-chat.js';

const createOpenAIProxy = options => createOneShotModelFaultProxy({ ...options, protocol: 'openai' });

async function fakeOpenAI(handler, run) {
  const server = createServer(handler);
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run('http://127.0.0.1:' + server.address().port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}

const eventLine = (text, done = false) => done ? 'data: [DONE]\r\n\r\n' :
  ': keepalive\r\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] }) + '\r\n\r\n';

test('real TCP: proxy cuts one OpenAI text stream and the client resets correctly', async () => {
  let upstreamCalls = 0;
  await fakeOpenAI(async (req, res) => {
    upstreamCalls++;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/prefix/v1/chat/completions');
    const incoming = [];
    for await (const chunk of req) incoming.push(chunk);
    const body = JSON.parse(Buffer.concat(incoming).toString());
    assert.equal(body.model, 'fake-local-model');
    assert.equal(body.stream, true);
    assert.equal(body.n, 1);
    assert.deepEqual(body.messages, [{ role: 'user', content: 'A safe test' }]);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (upstreamCalls === 1) {
      const frame = Buffer.from(eventLine('DISCARD ME 🌍'));
      for (const byte of frame) res.write(Buffer.from([byte]));
      const timer = setTimeout(() => {
        if (!res.destroyed) res.end(eventLine('not expected', true));
      }, 1500);
      res.on('close', () => clearTimeout(timer));
    } else {
      res.end(eventLine('NEW ANSWER') + eventLine('', true));
    }
  }, async upstream => {
    const proxy = await createOpenAIProxy({ upstream: upstream + "/prefix/v1" });
    try {
      let visible = '';
      const types = [];
      const result = await streamLocalChat({
        endpoint: proxy.endpoint, protocol: 'openai', model: 'fake-local-model',
        messages: [{ role: 'user', content: 'A safe test', images: ['not-forwarded'], tool_calls: [{ id: 'not-forwarded' }] }],
        headers: { 'x-rr-test-token': proxy.token },
        retries: 1, timeoutMs: 5000,
        onEvent(event) {
          types.push(event.type);
          if (event.type === 'reset') visible = '';
          if (event.type === 'delta') visible += event.text;
        },
      });
      assert.deepEqual(result, { attempts: 2 });
      assert.equal(visible, 'NEW ANSWER');
      assert.deepEqual(types, ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']);
      assert.deepEqual(proxy.snapshot(), {
        requests: 2, forcedCuts: 1, forwardedTextEvents: 1,
      });
      assert.equal(upstreamCalls, 2);
    } finally {
      await proxy.close();
    }
  });
});

test('proxy refuses unauthenticated and browser-origin requests before OpenAI', async () => {
  let calls = 0;
  await fakeOpenAI((_, res) => { calls++; res.end('unexpected'); }, async upstream => {
    const proxy = await createOpenAIProxy({ upstream });
    try {
      const body = JSON.stringify({ model: 'a', messages: [], stream: true });
      const denied = await fetch(proxy.endpoint + '/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      });
      assert.equal(denied.status, 403);
      const browser = await fetch(proxy.endpoint + '/v1/chat/completions', {
        method: 'POST', headers: {
          'content-type': 'application/json',
          origin: 'https://some-other-site.example',
          'x-rr-test-token': proxy.token,
        }, body,
      });
      assert.equal(browser.status, 403);
      const route = await fetch(proxy.endpoint + '/unknown');
      assert.equal(route.status, 404);
      assert.equal(calls, 0);
      assert.equal(proxy.snapshot().requests, 0);
    } finally { await proxy.close(); }
  });
});

test('proxy refuses remote upstreams and invalid model requests', async () => {
  await assert.rejects(createOpenAIProxy({
    upstream: 'https://api.example.com',
  }), /127\.0\.0\.1/);
  await fakeOpenAI((_, res) => res.end('unused'), async upstream => {
    const proxy = await createOpenAIProxy({ upstream });
    try {
      const response = await fetch(proxy.endpoint + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-rr-test-token': proxy.token },
        body: JSON.stringify({ model: 'm', messages: [], stream: false }),
      });
      assert.equal(response.status, 400);
      assert.equal(proxy.snapshot().requests, 0);
    } finally { await proxy.close(); }
  });
});

test('concurrent request bodies cannot exceed the two-request proxy limit', { timeout: 5000 }, async () => {
  let calls = 0;
  await fakeOpenAI((req, res) => {
    calls++;
    req.resume();
    res.writeHead(503).end('Unavailable');
  }, async upstream => {
    const proxy = await createOpenAIProxy({ upstream });
    const requests = [];
    try {
      const body = JSON.stringify({ model: 'm', messages: [], stream: true });
      const jobs = Array.from({ length: 3 }, () => {
        let sent;
        const started = new Promise(resolve => { sent = resolve; });
        const result = new Promise((resolve, reject) => {
          const req = request(proxy.endpoint + '/v1/chat/completions', {
            method: 'POST', agent: false,
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
              expect: '100-continue',
              'x-rr-test-token': proxy.token,
            },
          }, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
            res.on('error', reject);
          });
          req.on('error', reject);
          requests.push(req);
          req.once('continue', sent);
          req.flushHeaders();
        });
        return { started, result };
      });
      const results = Promise.all(jobs.map(job => job.result));
      await Promise.all(jobs.map(job => job.started));
      for (const req of requests) req.end(body);
      assert.deepEqual((await results).sort(), [429, 503, 503]);
      assert.equal(calls, 2);
      assert.equal(proxy.snapshot().requests, 2);
    } finally {
      for (const req of requests) req.destroy();
      await proxy.close();
    }
  });
});

test('model proxy rejects unsupported protocols and unsafe upstream URLs', async () => {
  await assert.rejects(createOneShotModelFaultProxy({ protocol: 'other' }), /protocol/);
  for (const upstream of ['http://localhost:1234', 'http://user:pass@127.0.0.1:1234',
    'http://127.0.0.1:1234/v1?key=value', 'http://127.0.0.1:1234/v1#fragment']) {
    await assert.rejects(createOneShotModelFaultProxy({ upstream }), /127\.0\.0\.1/);
  }
});

for (const protocol of ['ollama', 'openai']) {
  test(protocol + ': recovery CLI verifies a real connection cut', { timeout: 10000 }, async () => {
    let calls = 0;
    await fakeOpenAI((req, res) => {
      calls++;
      req.resume();
      const text = calls === 1 ? 'DISCARDED' : 'FINAL';
      if (protocol === 'ollama') {
        res.end(JSON.stringify({ message: { content: text }, done: false }) + '\n' +
          JSON.stringify({ done: true }) + '\n');
      } else {
        res.end(eventLine(text) + eventLine('', true));
      }
    }, async endpoint => {
      const child = spawn(process.execPath, ['examples/verify-model-recovery.mjs'], {
        cwd: new URL('../', import.meta.url),
        env: { ...process.env, MODEL_PROTOCOL: protocol, MODEL_ENDPOINT: endpoint,
          MODEL_NAME: 'test-model', MODEL_TIMEOUT_MS: '5000' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(code, 0, output);
      assert.match(output, /PASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset/);
      assert.match(output, /Final answer after reset:\nFINAL/);
      assert.doesNotMatch(output, /DISCARDED/);
      assert.equal(calls, 2);
    });
  });
}

test('OpenAI-compatible proxy cuts TCP after a fragmented SSE event and restarts', { timeout: 10000 }, async () => {
  const requests = [];
  await fakeOpenAI(async (req, res) => {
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
    const proxy = await createOneShotModelFaultProxy({ protocol: 'openai', upstream });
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


test('OpenAI proxy cannot report a cut after malformed or completed first events', async () => {
  for (const invalid of ['data: invalid\n\n', 'data: [DONE]\n\n', 'data: {"choices":[{"index":1,"delta":{"content":"wrong"}}]}\n\n']) {
    await fakeOpenAI((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(invalid + eventLine('late text'));
    }, async upstream => {
      const proxy = await createOpenAIProxy({ upstream });
      try {
        const response = await fetch(proxy.endpoint + '/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-rr-test-token': proxy.token },
          body: JSON.stringify({ model: 'm', messages: [], stream: true }),
        });
        assert.equal(response.status, 502);
        await response.text();
        assert.equal(proxy.snapshot().forcedCuts, 0);
      } finally {
        await proxy.close();
      }
    });
  }
});
