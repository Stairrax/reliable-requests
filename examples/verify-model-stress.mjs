import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { streamLocalChat, createStreamMetrics } from '../index.js';

const protocol = process.env.MODEL_PROTOCOL || 'openai';
const endpoint = new URL(process.env.MODEL_ENDPOINT ||
  (protocol === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8080/v1'));
const model = process.env.MODEL_NAME;
const profile = process.env.STRESS_PROFILE || 'default';
assert.ok(['default', 'slow'].includes(profile), 'STRESS_PROFILE must be default or slow');
const slow = profile === 'slow';
const rounds = Number(process.env.STRESS_ROUNDS || (slow ? 2 : 3));
const cancellations = Number(process.env.STRESS_CANCEL_ROUNDS || (slow ? 3 : 5));
const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS || 240000);

assert.ok(['openai', 'ollama'].includes(protocol), 'Invalid MODEL_PROTOCOL');
assert.ok(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' &&
  !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash,
  'Only local HTTP servers at 127.0.0.1 are supported');
assert.ok(model?.trim() && model.length <= 256, 'Set MODEL_NAME to the installed model');
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 5, 'STRESS_ROUNDS must be 1–5');
assert.ok(Number.isInteger(cancellations) && cancellations >= 1 && cancellations <= 10,
  'STRESS_CANCEL_ROUNDS must be 1–10');
assert.ok(Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 1200000,
  'MODEL_TIMEOUT_MS must be 1000–1200000');

const root = new AbortController();
const interrupt = () => root.abort();
process.once('SIGINT', interrupt);
const longPrompt = slow
  ? 'Write five practical tips for reliable JavaScript applications, one short sentence each.'
  : 'Write 30 numbered practical tips for building reliable JavaScript applications. Explain each tip in two sentences.';
const shortPrompt = 'Explain one practical advantage of HTTP in three short sentences.';
const rows = [];
let posts = 0;
let active = 0;
let maxActive = 0;
const mib = bytes => Math.round(bytes / 1048576 * 100) / 100;
const memory = () => {
  const { heapUsed, rss, external } = process.memoryUsage();
  return { heapMiB: mib(heapUsed), rssMiB: mib(rss), externalMiB: mib(external) };
};
const checkpoints = [];
let peak = memory();
let samples = 0;
function sample() {
  const current = memory();
  for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], current[key]);
  samples++;
}
function checkpoint(label) {
  sample();
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const current = memory();
  for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], current[key]);
  checkpoints.push({ label, ...current });
  console.log('MEMORY ' + label + ' ' + JSON.stringify(current));
}

async function generate(label, prompt, stop = false) {
  root.signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  root.signal.addEventListener('abort', abort, { once: true });
  const metrics = createStreamMetrics();
  let requests = 0;
  let eventCount = 0;
  let lateEvents = 0;
  let finished = false;
  let cancelled = false;
  let finishReason;
  let result;
  active++;
  maxActive = Math.max(maxActive, active);
  try {
    try {
      result = await streamLocalChat({
        endpoint, protocol, model,
        messages: [{ role: 'user', content: prompt }],
        timeoutMs,
        retries: 0,
        signal: controller.signal,
        fetchImpl: (input, init) => {
          requests++;
          posts++;
          if (!slow) return fetch(input, init);
          const limit = label.startsWith('long-') ? 160 : 64;
          const body = JSON.parse(init.body);
          if (protocol === 'openai') body.max_tokens = limit;
          else body.options = { ...body.options, num_predict: limit };
          return fetch(input, { ...init, body: JSON.stringify(body) });
        },
        onEvent(event) {
          if (finished) lateEvents++;
          eventCount++;
          metrics.record(event);
          if (stop && event.type === 'delta' && !cancelled) {
            cancelled = true;
            controller.abort();
          }
        },
      });
    } catch (error) {
      if (root.signal.aborted || !stop || !cancelled || error.name !== 'AbortError') {
        console.error('FAILED_STAGE ' + label + ' ' + JSON.stringify(metrics.snapshot()));
        throw error;
      }
    } finally {
      finished = true;
      metrics.finish();
    }

    const data = metrics.snapshot();
    assert.equal(requests, 1, label + ': expected one POST attempt');
    assert.equal(data.attempts, 1);
    assert.equal(data.retries, 0);
    assert.equal(data.resets, 0);
    assert.ok(data.visibleCharacters > 0, label + ': no model text');
    if (stop) {
      assert.ok(cancelled && !result && !data.completed);
      assert.equal(data.deltaEvents, 1, label + ': text after cancellation');
      const count = eventCount;
      await sleep(500, undefined, { signal: root.signal });
      assert.equal(eventCount, count, label + ': late events after cancellation');
      assert.equal(lateEvents, 0);
      assert.deepEqual(metrics.snapshot(), data);
    } else {
      assert.equal(result?.attempts, 1);
      assert.equal(data.completed, true);
      finishReason = result.finishReason;
      assert.notEqual(finishReason, 'content_filter', label + ': filtered response');
    }

    const row = { label, status: stop ? 'cancelled' : 'completed', requests,
      ...data, ...(finishReason === undefined ? {} : { finishReason }) };
    rows.push(row);
    console.log('PASS ' + JSON.stringify(row));
    if (label.startsWith('long-') && data.visibleCharacters < 1000) {
      console.log('NOTE: short long-stream sample; less than 1000 visible characters.');
    }
    sample();
  } finally {
    active--;
    root.signal.removeEventListener('abort', abort);
    controller.abort();
  }
}

async function main() {
  console.log('Node: ' + process.version + '; OS: ' + process.platform);
  console.log('Checkout: ' + execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  console.log('Model: ' + model + '; protocol: ' + protocol + '; endpoint: ' + endpoint.href);
  console.log('Profile: ' + profile + (slow ? '; requested output caps: 160/64 tokens' : ''));
  console.log('Long rounds: ' + rounds + '; parallel: 2; cancellations: ' + cancellations);
  console.log('Deadline per request: ' + timeoutMs + ' ms; retries: disabled');
  console.log('Memory scope: Node process only; GC checkpoints: ' + (typeof globalThis.gc === 'function'));
  console.log('Ctrl+C cancels the run.');

  checkpoint('baseline');
  for (let i = 1; i <= rounds; i++) await generate('long-' + i, longPrompt);
  checkpoint('after-sequential');

  const parallel = await Promise.allSettled([
    generate('parallel-1', shortPrompt),
    generate('parallel-2', shortPrompt),
  ]);
  for (const outcome of parallel) if (outcome.status === 'rejected') throw outcome.reason;
  assert.equal(maxActive, 2);
  checkpoint('after-parallel');

  for (let i = 1; i <= cancellations; i++) await generate('cancel-' + i, longPrompt, true);
  checkpoint('after-cancellations');
  await generate('final', shortPrompt);
  checkpoint('after-final');

  const completed = rows.filter(row => row.completed);
  const stopped = rows.filter(row => row.status === 'cancelled');
  assert.equal(completed.length, rounds + 3);
  assert.equal(stopped.length, cancellations);
  assert.equal(posts, rounds + cancellations + 3);
  assert.equal(active, 0);

  console.log('SUMMARY ' + JSON.stringify({
    profile,
    completed: completed.length,
    cancelled: stopped.length,
    posts,
    maxConcurrentClients: maxActive,
    receivedCharacters: rows.reduce((sum, row) => sum + row.receivedCharacters, 0),
    deltaEvents: rows.reduce((sum, row) => sum + row.deltaEvents, 0),
    sampledMemoryPeak: peak,
    memorySamples: samples,
    memoryCheckpoints: checkpoints,
  }));
  console.log('PASS: sequential, overlapping clients, repeated cancellation, and final generation');
  console.log('These samples do not establish leak freedom or simultaneous server-side inference.');
}

const sampler = setInterval(sample, 250);
sampler.unref();
try {
  await main();
} catch (error) {
  console.error((root.signal.aborted ? 'STOPPED: ' : 'FAIL: ') + (error.code || error.name) + ': ' + error.message);
  process.exitCode = root.signal.aborted ? 130 : 1;
} finally {
  clearInterval(sampler);
  process.removeListener('SIGINT', interrupt);
}
