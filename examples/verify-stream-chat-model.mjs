import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { collectText, streamChat } from '../index.js';
import { createOneShotModelFaultProxy } from './model-fault-proxy.mjs';

export async function verifyIteratorModel({ endpoint, protocol, model, timeoutMs = 180000 }) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Live verification requires a local HTTP server on 127.0.0.1');
  }
  if (!model) throw new Error('Set MODEL_NAME to the exact installed model ID');
  if (protocol !== 'ollama' && protocol !== 'openai') throw new Error('Invalid MODEL_PROTOCOL');
  const base = {
    endpoint, protocol, model, timeoutMs, retries: 0,
    messages: [{ role: 'user', content: 'Explain HTTP timeouts in two short sentences.' }],
    requestParams: protocol === 'ollama' ? { options: { num_predict: 64 } } : { max_tokens: 64 },
  };
  const report = [];
  const record = (scenario, start, details) => {
    const result = { scenario, status: 'PASS', elapsedMs: Math.round(performance.now() - start), ...details };
    report.push(result);
    console.log(JSON.stringify(result));
  };
  const normal = async scenario => {
    const start = performance.now();
    let text = '';
    let chunks = 0;
    let complete = false;
    for await (const event of streamChat(base)) {
      if (event.type === 'delta') { text += event.text; chunks++; }
      if (event.type === 'done') complete = true;
    }
    assert.ok(complete && text.trim());
    record(scenario, start, { chunks, characters: text.length });
  };
  await normal('iterator-completion');
  {
    const start = performance.now();
    const text = await collectText(base);
    assert.ok(text.trim());
    record('collect-text', start, { characters: text.length });
  }
  {
    const start = performance.now();
    let stopped = false;
    const it = streamChat(base);
    for await (const event of it) {
      if (event.type === 'delta') { stopped = true; break; }
    }
    assert.ok(stopped);
    assert.deepEqual(await it.next(), { done: true, value: undefined });
    record('iterator-break', start, {});
  }
  {
    const start = performance.now();
    const controller = new AbortController();
    const reason = Object.freeze(new Error('live verification stop'));
    let stopped = false;
    try {
      for await (const event of streamChat({ ...base, signal: controller.signal })) {
        if (event.type === 'delta') { stopped = true; controller.abort(reason); }
      }
      assert.fail('Expected cancellation');
    } catch (error) {
      assert.equal(error, reason);
    }
    assert.ok(stopped);
    record('caller-abort', start, {});
  }
  await normal('fresh-generation-after-cancel');
  {
    const start = performance.now();
    const proxy = await createOneShotModelFaultProxy({ upstream: endpoint, protocol });
    try {
      const events = [];
      let visible = '';
      for await (const event of streamChat({
        ...base, endpoint: proxy.endpoint, retries: 1, headers: { 'x-rr-test-token': proxy.token },
      })) {
        events.push(event.type + ':' + event.attempt);
        if (event.type === 'delta') visible += event.text;
        if (event.type === 'retry') assert.equal(event.partial, true);
        if (event.type === 'reset') visible = '';
      }
      assert.deepEqual(proxy.snapshot(), { requests: 2, forcedCuts: 1, forwardedTextEvents: 1 });
      assert.deepEqual(events.slice(0, 5), ['attempt:1', 'delta:1', 'retry:1', 'reset:2', 'attempt:2']);
      assert.equal(events.at(-1), 'done:2');
      assert.ok(events.slice(5, -1).length && events.slice(5, -1).every(e => e === 'delta:2'));
      assert.ok(visible.trim());
      record('iterator-forced-recovery', start, { events: events.length, characters: visible.length });
    } finally {
      await proxy.close();
    }
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const protocol = process.env.MODEL_PROTOCOL || 'ollama';
  const endpoint = process.env.MODEL_ENDPOINT || (protocol === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1');
  const model = process.env.MODEL_NAME;
  let commit = 'unknown';
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
  console.log(JSON.stringify({ commit, node: process.version, platform: process.platform, arch: process.arch, protocol, endpoint, model, serverVersion: process.env.MODEL_SERVER_VERSION || 'not recorded' }));
  try {
    await verifyIteratorModel({ endpoint, protocol, model, timeoutMs: Number(process.env.MODEL_TIMEOUT_MS || 180000) });
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
