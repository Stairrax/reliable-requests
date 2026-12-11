import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { streamChat } from '../index.js';

const base = { endpoint: 'http://127.0.0.1:11434', protocol: 'ollama', model: 'test', messages: [], retries: 0, timeoutMs: 5000 };
const line = text => JSON.stringify({ message: { content: text } }) + '\n';
const done = '{"done":true}\n';

async function withServer(handler, use) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await use('http://127.0.0.1:' + server.address().port); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('stalled iterator stops reading further source chunks', async () => {
  let pulls = 0;
  let cancelled = false;
  const bytes = new TextEncoder().encode(line('x').repeat(5000));
  const body = new ReadableStream({ pull(c) { pulls++; c.enqueue(bytes); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const it = streamChat({ ...base, fetchImpl: async () => new Response(body) });
  try {
    assert.equal((await it.next()).value.type, 'attempt');
    assert.equal((await it.next()).value.text, 'x');
    await sleep(30);
    assert.equal(pulls, 1);
  } finally { await it.return(); }
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('breaking from real HTTP stream closes the active response', async () => {
  let responseClosed = false;
  let requests = 0;
  await withServer((req, res) => {
    requests++;
    req.resume();
    res.on('close', () => { responseClosed = true; });
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(line('first'));
  }, async endpoint => {
    for await (const event of streamChat({ ...base, endpoint })) {
      if (event.type === 'delta') { assert.equal(event.text, 'first'); break; }
    }
    const until = performance.now() + 2000;
    while (!responseClosed && performance.now() < until) await sleep(10);
    assert.equal(responseClosed, true);
    assert.equal(requests, 1);
  });
});

test('iterator restarts after real HTTP response interruption', async () => {
  let requests = 0;
  let cut;
  await withServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    if (++requests === 1) {
      cut = () => res.destroy();
      res.write(line('old'));
    } else res.end(line('new') + done);
  }, async endpoint => {
    let answer = '';
    const types = [];
    for await (const event of streamChat({ ...base, endpoint, retries: 1 })) {
      types.push(event.type);
      if (event.type === 'reset') answer = '';
      if (event.type === 'delta') {
        answer += event.text;
        if (event.text === 'old') cut();
      }
    }
    assert.equal(answer, 'new');
    assert.equal(requests, 2);
    assert.deepEqual(types, ['attempt', 'delta', 'retry', 'reset', 'attempt', 'delta', 'done']);
  });
});
