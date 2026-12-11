import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { verifyIteratorModel } from '../examples/verify-stream-chat-model.mjs';

for (const protocol of ['ollama', 'openai']) {
  test('live verification harness checks ' + protocol + ' through real HTTP', { timeout: 15000 }, async () => {
    let calls = 0;
    const server = createServer((req, res) => {
      calls++;
      req.resume();
      const expected = protocol === 'ollama' ? '/api/chat' : '/v1/chat/completions';
      if (req.url !== expected) return res.writeHead(404).end();
      const text = protocol === 'ollama'
        ? '{"message":{"content":"hello"},"done":false}\n'
        : 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
      const done = protocol === 'ollama' ? '{"done":true}\n' : 'data: [DONE]\n\n';
      res.writeHead(200, { 'content-type': protocol === 'ollama' ? 'application/x-ndjson' : 'text/event-stream' });
      res.write(text);
      const timer = setTimeout(() => res.end(done), 150);
      res.once('close', () => clearTimeout(timer));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const report = await verifyIteratorModel({
        protocol, endpoint: 'http://127.0.0.1:' + server.address().port, model: 'fixture', timeoutMs: 5000,
      });
      assert.deepEqual(report.map(r => r.scenario), [
        'iterator-completion', 'collect-text', 'iterator-break', 'caller-abort',
        'fresh-generation-after-cancel', 'iterator-forced-recovery',
      ]);
      assert.equal(calls, 7);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}

test('live verification refuses remote endpoints before sending requests', async () => {
  await assert.rejects(verifyIteratorModel({ endpoint: 'https://example.com', protocol: 'openai', model: 'fixture' }), /127.0.0.1/);
});
