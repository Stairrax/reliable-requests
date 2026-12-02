import assert from 'node:assert/strict';
import { createOneShotModelFaultProxy } from './model-fault-proxy.mjs';
import { streamLocalChat } from '../src/local-chat.js';
import { createStreamMetrics } from '../src/metrics.js';

export async function runModelRecovery({ protocol, endpoint, model, timeoutMs }) {
  if (!model) throw new Error('Set MODEL_NAME to the exact model ID served by your local server');
  const proxy = await createOneShotModelFaultProxy({ upstream: endpoint, protocol });
  const metrics = createStreamMetrics();
  const events = [];
  let visible = '';
  try {
    console.log('Local model: ' + model);
    console.log('The test will interrupt the FIRST response after actual model text arrives.');
    console.log('The local server stays running; the SECOND response will be delivered normally.\n');
    const result = await streamLocalChat({
      endpoint: proxy.endpoint,
      protocol,
      model,
      messages: [{
        role: 'user',
        content: 'Explain in two short sentences why a local AI app should handle broken network streams.',
      }],
      headers: { 'x-rr-test-token': proxy.token },
      timeoutMs,
      retries: 1,
      onEvent(event) {
        metrics.record(event);
        events.push(event.type + ':' + event.attempt);
        if (event.type === 'attempt') console.log('Generation attempt ' + event.attempt);
        if (event.type === 'delta') visible += event.text;
        if (event.type === 'retry') {
          assert.equal(event.partial, true);
          console.log('First connection interrupted: retrying safely');
        }
        if (event.type === 'reset') {
          visible = '';
          console.log('RESET: discarded partial text before the new answer');
        }
        if (event.type === 'done') console.log('Second generation completed');
      },
    });
    metrics.finish();
    const stats = proxy.snapshot();
    const summary = metrics.snapshot();
    assert.deepEqual(stats, { requests: 2, forcedCuts: 1, forwardedTextEvents: 1 });
    assert.equal(result.attempts, 2);
    assert.deepEqual(events.slice(0, 5), ['attempt:1', 'delta:1', 'retry:1', 'reset:2', 'attempt:2']);
    assert.equal(events.at(-1), 'done:2');
    const fresh = events.slice(5, -1);
    assert.ok(fresh.length > 0 && fresh.every(event => event === 'delta:2'), events.join(', '));
    assert.ok(visible.trim() && summary.completed);
    console.log('\nFinal answer after reset:\n' + visible.trim());
    console.log('\nPASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset.');
    console.log('Elapsed: ' + summary.elapsedMs + ' ms; visible characters: ' + summary.visibleCharacters + '.');
    console.log('Finish reason: ' + (result.finishReason ?? 'not reported'));
    console.log('No text from the interrupted attempt was appended to the final answer.');
  } finally {
    await proxy.close();
  }
}
