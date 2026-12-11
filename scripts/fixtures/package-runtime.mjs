import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import * as api from 'reliable-requests';

assert.deepEqual(Object.keys(api).sort(), [
  'HttpError', 'InvalidStreamEventError', 'ModelRedirectError',
  'RequestTimeoutError', 'StreamEventTooLongError', 'StreamInterruptedError',
  'StreamLineTooLongError', 'StreamTimeoutError', 'UnsupportedModelOutputError',
  'collectText', 'createStreamMetrics', 'reliableRequest', 'streamChat', 'streamLocalChat',
].sort());
await assert.rejects(import('reliable-requests/src/index.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });

const server = createServer((req, res) => {
  req.resume();
  if (req.url === '/missing') return res.writeHead(404).end();
  if (req.url === '/api/chat') {
    res.setHeader('content-type', 'application/x-ndjson');
    res.write(JSON.stringify({ message: { content: 'Привет' } }) + '\n');
    return res.end(JSON.stringify({ done: true, done_reason: 'stop' }) + '\n');
  }
  if (req.url === '/v1/chat/completions') {
    res.setHeader('content-type', 'text/event-stream');
    res.write('data: {"choices":[{"delta":{"content":"Привет"}}]}\n\n');
    return res.end('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }
  res.end('ready');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
try {
  const response = await api.reliableRequest(endpoint);
  assert.equal(await response.text(), 'ready');
  assert.equal(await api.reliableRequest(endpoint, { consume: response => response.text() }), 'ready');
  await assert.rejects(api.reliableRequest(endpoint + '/missing'), error =>
    error instanceof api.HttpError && error.status === 404 && error.attempts === 1);
  await assert.rejects(api.streamLocalChat({
    endpoint, model: 'fixture', messages: [], firstTextTimeoutMs: 30,
    fetchImpl: async () => new Promise(() => {}), onEvent() {},
  }), error => error instanceof api.StreamTimeoutError && error.code === 'STREAM_TIMEOUT' &&
    error.phase === 'first-text' && error.timeoutMs === 30);
  for (const protocol of ['ollama', 'openai']) {
    let answer = '';
    const metrics = api.createStreamMetrics();
    const result = await api.streamLocalChat({
      endpoint, protocol, model: 'fixture', messages: [{ role: 'user', content: 'Hello' }],
      firstTextTimeoutMs: 5000, idleTimeoutMs: 5000,
      onEvent(event) {
        metrics.record(event);
        if (event.type === 'reset') answer = '';
        if (event.type === 'delta') answer += event.text;
      },
    });
    assert.equal(await api.collectText({
      endpoint, protocol, model: 'fixture', messages: [{ role: 'user', content: 'Hello' }],
    }), 'Привет');
    const iterated = [];
    let iteratedText = '';
    for await (const event of api.streamChat({ endpoint, protocol, model: 'fixture', messages: [] })) {
      iterated.push(event.type);
      if (event.type === 'reset') iteratedText = '';
      if (event.type === 'delta') iteratedText += event.text;
    }
    assert.equal(iteratedText, 'Привет');
    assert.deepEqual(iterated, ['attempt', 'delta', 'done']);
    assert.equal(answer, 'Привет');
    assert.deepEqual(result, { attempts: 1, finishReason: 'stop' });
    assert.equal(metrics.snapshot().completed, true);
    assert.equal(metrics.snapshot().visibleCharacters, 6);
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
console.log('Installed package: exports, HTTP, Ollama, OpenAI and metrics passed');
