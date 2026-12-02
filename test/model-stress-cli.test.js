import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

for (const [protocol, profile] of [['openai', 'default'], ['ollama', 'default'], ['openai', 'slow'], ['ollama', 'slow']]) {
  test('stress CLI: ' + protocol + '/' + profile + ' completes bounded workload on loopback', { timeout: 15000 }, async () => {
    let calls = 0;
    const bodies = [];
    let active = 0;
    let peak = 0;
    const sockets = new Set();
    const timers = new Set();
    const server = createServer((req, res) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, protocol === 'openai' ? '/v1/chat/completions' : '/api/chat');
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => bodies.push(JSON.parse(raw)));
      calls++;
      active++;
      peak = Math.max(peak, active);
      res.setHeader('content-type', protocol === 'openai' ? 'text/event-stream' : 'application/x-ndjson');
      const text = protocol === 'openai'
        ? 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'
        : '{"message":{"content":"hello"},"done":false}\n';
      const done = protocol === 'openai'
        ? 'data: [DONE]\n\n'
        : '{"done":true,"done_reason":"stop"}\n';
      res.write(text);
      const timer = setTimeout(() => {
        timers.delete(timer);
        res.end(done);
      }, 120);
      timers.add(timer);
      res.on('close', () => {
        active--;
        clearTimeout(timer);
        timers.delete(timer);
      });
    });
    server.on('connection', socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let child;
    try {
      const endpoint = 'http://127.0.0.1:' + server.address().port;
      child = spawn(process.execPath, ['--expose-gc', 'examples/verify-model-stress.mjs'], {
        cwd: root,
        env: {
          ...process.env,
          MODEL_PROTOCOL: protocol,
          MODEL_ENDPOINT: endpoint,
          MODEL_NAME: 'fixture',
          STRESS_PROFILE: profile,
          STRESS_ROUNDS: '1',
          STRESS_CANCEL_ROUNDS: '2',
          MODEL_TIMEOUT_MS: '5000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      assert.equal(code, 0, stdout + '\n' + stderr);
      const summary = JSON.parse(stdout.split('\n').find(line => line.startsWith('SUMMARY ')).slice(8));
      assert.equal(summary.profile, profile);
      assert.equal(summary.completed, 4);
      assert.equal(summary.cancelled, 2);
      assert.equal(summary.posts, 6);
      assert.equal(summary.maxConcurrentClients, 2);
      assert.equal(summary.memoryCheckpoints.length, 5);
      assert.equal(calls, 6);
      assert.equal(bodies.length, 6);
      const limits = bodies.map(body => protocol === 'openai' ? body.max_tokens : body.options?.num_predict);
      assert.deepEqual(limits, profile === 'slow' ? [160, 64, 64, 64, 64, 64] : Array(6).fill(undefined));
      assert.ok(peak >= 2, 'Expected overlapping server requests');
      assert.ok(stdout.includes('NOTE: short long-stream sample'));
    } finally {
      if (child && child.exitCode === null) child.kill();
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
