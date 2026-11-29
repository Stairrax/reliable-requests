import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startDemoServer } from '../examples/demo/server.mjs';

test('demo rejects malformed request URLs and continues serving pages', async () => {
  const { server, url } = await startDemoServer({ port: 0 });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = request(url, { path: 'http://[', agent: false }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(2000, () => req.destroy(new Error('Request timed out')));
      req.end();
    });
    assert.equal(status, 400);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Reliable Requests/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
