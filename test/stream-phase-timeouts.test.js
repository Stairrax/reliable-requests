import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { streamLocalChat, StreamTimeoutError, RequestTimeoutError } from '../index.js';

const defaults = { endpoint: 'http://127.0.0.1:8080', model: 'test', messages: [], retries: 2, timeoutMs: 3000 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const timeout = (phase, limit) => error => error instanceof StreamTimeoutError &&
  error.code === 'STREAM_TIMEOUT' && error.phase === phase && error.timeoutMs === limit;

const frames = {
  openai: {
    text: text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n',
    heartbeat: ': keepalive\n\ndata: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n',
    done: 'data: [DONE]\n\n',
  },
  ollama: {
    text: text => JSON.stringify({ message: { content: text }, done: false }) + '\n',
    heartbeat: '{"message":{"role":"assistant","content":""},"done":false}\n',
    done: '{"done":true}\n',
  },
};

function stalled(first, heartbeat = '') {
  const encoder = new TextEncoder();
  let interval;
  let cancelled = 0;
  const response = new Response(new ReadableStream({
    start(source) {
      if (first) source.enqueue(encoder.encode(first));
      if (heartbeat) interval = setInterval(() => source.enqueue(encoder.encode(heartbeat)), 15);
    },
    cancel() {
      cancelled++;
      clearInterval(interval);
    },
  }));
  return { response, cancelled: () => cancelled, close: () => clearInterval(interval) };
}

test('invalid phase timeout options fail before fetch', async () => {
  for (const name of ['firstTextTimeoutMs', 'idleTimeoutMs']) {
    for (const value of [0, -1, 1.5, Infinity, NaN, null, '10', 2147483648]) {
      await assert.rejects(streamLocalChat({
        ...defaults, [name]: value,
        fetchImpl: async () => assert.fail('Unexpected fetch'),
        onEvent() {},
      }), RangeError);
    }
  }
});

test('first-text deadline includes waiting for headers even if fetch ignores abort', async () => {
  let signal;
  let calls = 0;
  let lateResponse;
  const events = [];
  const delayed = new Promise(resolve => { lateResponse = resolve; });
  await assert.rejects(streamLocalChat({
    ...defaults, firstTextTimeoutMs: 60,
    fetchImpl: async (_, init) => { calls++; signal = init.signal; return delayed; },
    shouldRetryError() { assert.fail('Timeout must not reach retry predicate'); },
    onEvent: e => events.push(e.type),
  }), timeout('first-text', 60));
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
  assert.deepEqual(events, ['attempt']);
  const late = stalled(frames.openai.text('late text'));
  lateResponse(late.response);
  await wait(20);
  assert.equal(late.cancelled(), 1);
  assert.deepEqual(events, ['attempt']);
});

for (const protocol of ['openai', 'ollama']) {
  const frame = frames[protocol];

  test(protocol + ': empty deltas and heartbeats do not prolong first-text timeout', async () => {
    const source = stalled(frame.heartbeat, frame.heartbeat);
    const events = [];
    let calls = 0;
    try {
      await assert.rejects(streamLocalChat({
        ...defaults, protocol, firstTextTimeoutMs: 100,
        fetchImpl: async () => { calls++; return source.response; },
        onEvent: e => events.push(e.type),
      }), timeout('first-text', 100));
      assert.equal(calls, 1);
      assert.equal(source.cancelled(), 1);
      assert.deepEqual(events, ['attempt']);
    } finally { source.close(); }
  });

  test(protocol + ': idle deadline preserves partial text and never retries', async () => {
    const source = stalled(frame.text('keep'), frame.heartbeat);
    let visible = '';
    let calls = 0;
    const events = [];
    try {
      await assert.rejects(streamLocalChat({
        ...defaults, protocol, firstTextTimeoutMs: 500, idleTimeoutMs: 100,
        fetchImpl: async () => { calls++; return source.response; },
        shouldRetryError() { assert.fail('Timeout must not reach retry predicate'); },
        onEvent(e) {
          events.push(e.type);
          if (e.type === 'delta') visible += e.text;
        },
      }), timeout('idle', 100));
      assert.equal(calls, 1);
      assert.equal(source.cancelled(), 1);
      assert.equal(visible, 'keep');
      assert.deepEqual(events, ['attempt', 'delta']);
    } finally { source.close(); }
  });

  test(protocol + ': an empty completed response is valid', async () => {
    const events = [];
    const result = await streamLocalChat({
      ...defaults, protocol, firstTextTimeoutMs: 500, idleTimeoutMs: 500,
      fetchImpl: async () => new Response(frame.heartbeat + frame.done),
      onEvent: e => events.push(e.type),
    });
    assert.equal(result.attempts, 1);
    assert.deepEqual(events, ['attempt', 'done']);
  });

  test(protocol + ': deadlines are fresh after interrupted generation and retry backoff', async () => {
    let calls = 0;
    const events = [];
    const result = await streamLocalChat({
      ...defaults, protocol, firstTextTimeoutMs: 150, idleTimeoutMs: 150,
      fetchImpl: async () => new Response(++calls === 1 ? frame.text('old') : frame.text('new') + frame.done),
      onEvent: e => events.push([e.type, e.attempt]),
    });
    assert.equal(result.attempts, 2);
    assert.deepEqual(events, [
      ['attempt', 1], ['delta', 1], ['retry', 1], ['reset', 2],
      ['attempt', 2], ['delta', 2], ['done', 2],
    ]);
  });
}

test('idle clock starts at first text and restarts for each later nonempty delta', async () => {
  const encoder = new TextEncoder();
  const timers = [];
  const events = [];
  try {
    const result = await streamLocalChat({
      ...defaults, idleTimeoutMs: 400,
      fetchImpl: async () => new Response(new ReadableStream({
        start(source) {
          for (let i = 0; i < 6; i++) {
            timers.push(setTimeout(() => {
              source.enqueue(encoder.encode(frames.openai.text('x')));
            }, 550 + i * 100));
          }
          timers.push(setTimeout(() => {
            source.enqueue(encoder.encode(frames.openai.done));
            source.close();
          }, 1150));
        },
        cancel() { timers.forEach(clearTimeout); },
      })),
      onEvent: e => events.push(e.type),
    });
    assert.equal(result.attempts, 1);
    assert.equal(events.filter(type => type === 'delta').length, 6);
    assert.equal(events.at(-1), 'done');
  } finally { timers.forEach(clearTimeout); }
});

test('total deadline still wins when configured earlier', async () => {
  await assert.rejects(streamLocalChat({
    ...defaults, timeoutMs: 60, firstTextTimeoutMs: 500,
    fetchImpl: async () => new Promise(() => {}),
    onEvent() {},
  }), error => error instanceof RequestTimeoutError && error.timeoutMs === 60);
});

test('caller cancellation keeps AbortError and emits no retry or late events', async () => {
  const caller = new AbortController();
  const source = stalled(frames.openai.text('hello'));
  const events = [];
  await assert.rejects(streamLocalChat({
    ...defaults, signal: caller.signal, firstTextTimeoutMs: 500, idleTimeoutMs: 500,
    fetchImpl: async () => source.response,
    onEvent(e) {
      events.push(e.type);
      if (e.type === 'delta') caller.abort();
    },
  }), { name: 'AbortError' });
  assert.equal(source.cancelled(), 1);
  assert.deepEqual(events, ['attempt', 'delta']);
});

test('phase deadline is checked between frames even if a callback blocks the event loop', async () => {
  const events = [];
  await assert.rejects(streamLocalChat({
    ...defaults, idleTimeoutMs: 30,
    fetchImpl: async () => new Response(frames.openai.text('a') + frames.openai.text('b') + frames.openai.done),
    onEvent(e) {
      events.push(e.type);
      if (e.type === 'delta') {
        const until = performance.now() + 60;
        while (performance.now() < until) {}
      }
    },
  }), timeout('idle', 30));
  assert.deepEqual(events, ['attempt', 'delta']);
});

test('real HTTP: idle deadline closes the stalled response socket without another request', { timeout: 5000 }, async () => {
  let calls = 0;
  const sockets = new Set();
  let closed;
  const disconnected = new Promise(resolve => { closed = resolve; });
  const server = createServer((req, res) => {
    calls++;
    req.resume();
    res.on('close', closed);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(frames.openai.text('partial'));
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const events = [];
    await assert.rejects(streamLocalChat({
      ...defaults, endpoint: 'http://127.0.0.1:' + server.address().port,
      firstTextTimeoutMs: 1000, idleTimeoutMs: 120, onEvent: e => events.push(e.type),
    }), timeout('idle', 120));
    let timer;
    try {
      await Promise.race([disconnected, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Response stayed open')), 2000);
      })]);
    } finally { clearTimeout(timer); }
    assert.equal(calls, 1);
    assert.deepEqual(events, ['attempt', 'delta']);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});
