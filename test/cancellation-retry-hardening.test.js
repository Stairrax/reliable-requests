import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { pause } from '../src/retry.js';
import { parseEndpoint, isLoopback } from '../src/endpoint.js';
import {
  reliableRequest,
  streamLocalChat,
  RequestTimeoutError,
  StreamTimeoutError,
  ModelRedirectError,
  UnsupportedModelOutputError,
  InvalidStreamEventError,
  StreamLineTooLongError,
  StreamEventTooLongError,
} from '../index.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const turn = () => new Promise(resolve => setImmediate(resolve));
const options = { endpoint: 'http://localhost:1234', model: 'test', messages: [], retries: 1 };

test('pause cleans up abort listeners on completion, cancellation and pre-abort', async () => {
  const controller = new AbortController();
  const reason = new Error('cancel delay');
  await pause(1, controller.signal);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const pending = pause(1000, controller.signal);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(pause(1000, controller.signal), error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('pause also observes an abort during listener registration', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const reason = new Error('abort during registration');
  const add = signal.addEventListener.bind(signal);
  signal.addEventListener = (...args) => {
    controller.abort(reason);
    add(...args);
  };
  await assert.rejects(pause(1000, signal), error => error === reason);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

for (const mode of ['abort', 'timeout']) {
  for (const status of [200, 503]) {
    test('late HTTP ' + status + ' response is discarded after ' + mode, { timeout: 3000 }, async () => {
      const caller = new AbortController();
      const entered = deferred();
      const late = deferred();
      const cancelled = deferred();
      let calls = 0, consumed = 0, classified = 0;
      const pending = reliableRequest('http://localhost', {
        signal: caller.signal,
        timeoutMs: mode === 'timeout' ? 30 : 1000,
        retries: 2,
        fetchImpl: (_, init) => {
          calls++;
          entered.resolve(init.signal);
          return late.promise;
        },
        consume: () => { consumed++; },
        shouldRetryError: () => { classified++; return true; },
      });
      const outcome = assert.rejects(pending, mode === 'timeout' ? RequestTimeoutError : { name: 'AbortError' });
      const inner = await entered.promise;
      if (mode === 'abort') caller.abort();
      await outcome;
      assert.equal(inner.aborted, true);
      late.resolve(new Response(new ReadableStream({
        cancel() { cancelled.resolve(); },
      }), { status }));
      await cancelled.promise;
      await turn();
      assert.equal(calls, 1);
      assert.equal(consumed, 0);
      assert.equal(classified, 0);
      assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    });
  }

  test('late fetch rejection after ' + mode + ' never retries', { timeout: 3000 }, async () => {
    const caller = new AbortController();
    const entered = deferred();
    const late = deferred();
    let calls = 0, classified = 0;
    const pending = reliableRequest('http://localhost', {
      signal: caller.signal,
      timeoutMs: mode === 'timeout' ? 30 : 1000,
      fetchImpl: () => { calls++; entered.resolve(); return late.promise; },
      shouldRetryError: () => { classified++; return true; },
    });
    const outcome = assert.rejects(pending, mode === 'timeout' ? RequestTimeoutError : { name: 'AbortError' });
    await entered.promise;
    if (mode === 'abort') caller.abort();
    await outcome;
    late.reject(new TypeError('late network failure'));
    await turn();
    assert.equal(calls, 1);
    assert.equal(classified, 0);
  });

  test('late consumer completion after ' + mode + ' cannot change the outcome', { timeout: 3000 }, async () => {
    const caller = new AbortController();
    const entered = deferred();
    const late = deferred();
    let calls = 0, classified = 0;
    const pending = reliableRequest('http://localhost', {
      signal: caller.signal,
      timeoutMs: mode === 'timeout' ? 30 : 1000,
      fetchImpl: async () => { calls++; return new Response('ok'); },
      consume: (_, signal) => { entered.resolve(signal); return late.promise; },
      shouldRetryError: () => { classified++; return true; },
    });
    const outcome = assert.rejects(pending, mode === 'timeout' ? RequestTimeoutError : { name: 'AbortError' });
    const inner = await entered.promise;
    if (mode === 'abort') caller.abort();
    await outcome;
    assert.equal(inner.aborted, true);
    late.resolve('too late');
    await turn();
    assert.equal(calls, 1);
    assert.equal(classified, 0);
  });
}

test('late model response is discarded without additional events after cancellation', { timeout: 3000 }, async () => {
  const caller = new AbortController();
  const entered = deferred();
  const late = deferred();
  const cancelled = deferred();
  const events = [];
  let calls = 0;
  const pending = streamLocalChat({
    ...options,
    signal: caller.signal,
    onEvent: event => events.push(event.type),
    fetchImpl: () => { calls++; entered.resolve(); return late.promise; },
  });
  const outcome = assert.rejects(pending, { name: 'AbortError' });
  await entered.promise;
  caller.abort();
  await outcome;
  late.resolve(new Response(new ReadableStream({
    cancel() { cancelled.resolve(); },
  })));
  await cancelled.promise;
  await turn();
  assert.equal(calls, 1);
  assert.deepEqual(events, ['attempt']);
});

test('known terminal stream errors cannot be retried by custom transport policy', async () => {
  for (const protocol of ['openai', 'ollama']) {
    for (const phase of ['fetch', 'read']) {
      const errors = [
        new StreamTimeoutError('idle', 50),
        new ModelRedirectError(),
        new UnsupportedModelOutputError(),
        new InvalidStreamEventError(protocol, 'content'),
        new StreamLineTooLongError(100),
        new StreamEventTooLongError(100),
      ];
      for (const error of errors) {
        let calls = 0, classified = 0;
        const events = [];
        await assert.rejects(streamLocalChat({
          ...options, protocol,
          onEvent: event => events.push(event.type),
          shouldRetryError: () => { classified++; return true; },
          fetchImpl: async () => {
            calls++;
            if (phase === 'fetch') throw error;
            return new Response(new ReadableStream({
              start(controller) { controller.error(error); },
            }));
          },
        }), received => received === error);
        assert.equal(calls, 1);
        assert.equal(classified, 0);
        assert.deepEqual(events, ['attempt']);
      }
    }
  }
});

test('ordinary network TypeError remains retryable with default and custom policies', async () => {
  for (const protocol of ['openai', 'ollama']) {
    for (const phase of ['fetch', 'read']) {
      for (const custom of [false, true]) {
        const failure = new TypeError('network disconnected');
        const contexts = [];
        const events = [];
        let calls = 0;
        const result = await streamLocalChat({
          ...options, protocol,
          onEvent: event => events.push(event),
          ...(custom ? {
            shouldRetryError(error, context) {
              assert.equal(error, failure);
              contexts.push(context);
              return true;
            },
          } : {}),
          fetchImpl: async () => {
            if (++calls === 1) {
              if (phase === 'fetch') throw failure;
              return new Response(new ReadableStream({
                start(controller) { controller.error(failure); },
              }));
            }
            return new Response(protocol === 'openai'
              ? 'data: [DONE]\n\n'
              : '{"done":true}\n');
          },
        });
        assert.equal(result.attempts, 2);
        assert.equal(calls, 2);
        assert.deepEqual(events.map(event => event.type), ['attempt', 'retry', 'attempt', 'done']);
        assert.equal(events[1].error, failure);
        assert.deepEqual(contexts, custom ? [{ attempt: 1, method: 'POST', phase }] : []);
      }
    }
  }
});

test('loopback policy follows normalized URL hosts without trusting aliases', async () => {
  const local = [
    'http://127.1',
    'http://127.0.1',
    'http://2130706433',
    'http://0x7f000001',
    'http://0177.0.0.1',
    'http://127.0.0.1.',
    'https://LOCALHOST:443',
    'http://[0:0:0:0:0:0:0:1]',
  ];
  const remote = [
    'http://localhost.',
    'http://model.localhost',
    'http://localhost.localdomain',
    'http://loopback.test',
    'http://126.255.255.255',
    'http://128.0.0.0',
    'http://0.0.0.0',
    'http://[::]',
    'http://[::ffff:7f00:1]',
    'http://[::ffff:127.255.255.255]',
  ];
  for (const endpoint of local) {
    assert.equal(isLoopback(parseEndpoint(endpoint)), true, endpoint);
    let calls = 0;
    await streamLocalChat({
      ...options, endpoint,
      onEvent() {},
      fetchImpl: async () => { calls++; return new Response('data: [DONE]\n\n'); },
    });
    assert.equal(calls, 1);
  }
  for (const endpoint of remote) {
    assert.equal(isLoopback(parseEndpoint(endpoint)), false, endpoint);
    await assert.rejects(streamLocalChat({
      ...options, endpoint,
      onEvent() {},
      fetchImpl: () => assert.fail('remote request without opt-in'),
    }), /allowRemoteRetries/);
  }
});
