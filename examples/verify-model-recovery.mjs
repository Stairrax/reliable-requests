import { createOneShotModelFaultProxy } from './model-fault-proxy.mjs';
import { streamLocalChat } from '../src/local-chat.js';
import { createStreamMetrics } from '../src/metrics.js';

const protocol = process.env.MODEL_PROTOCOL || 'ollama';
const model = process.env.MODEL_NAME;
const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS || 180_000);
const endpoint = process.env.MODEL_ENDPOINT ||
  (protocol === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1');

async function main() {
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
        events.push(event.type);
        if (event.type === 'attempt') console.log('Generation attempt ' + event.attempt);
        if (event.type === 'delta') visible += event.text;
        if (event.type === 'retry') console.log('First connection interrupted: retrying safely');
        if (event.type === 'reset') {
          visible = '';
          console.log('RESET: discarded partial text before the new answer');
        }
        if (event.type === 'done') console.log('Second generation completed');
      },
    });
    metrics.finish();
    const proxyStats = proxy.snapshot();
    const summary = metrics.snapshot();
    if (result.attempts !== 2 || proxyStats.requests !== 2 ||
        proxyStats.forcedCuts !== 1 || summary.resets !== 1 || summary.retries !== 1 ||
        !events.includes('delta') || !visible.trim() || !summary.completed) {
      throw new Error('The recovery sequence was not completed as expected');
    }
    console.log('\nFinal answer after reset:\n' + visible.trim());
    console.log('\nPASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset.');
    console.log('Elapsed: ' + summary.elapsedMs + ' ms; visible characters: ' +
      summary.visibleCharacters + '.');
    console.log('No text from the interrupted attempt was appended to the final answer.');
  } finally {
    await proxy.close();
  }
}

try {
  await main();
} catch (error) {
  console.error('\nFAIL: ' + (error.code || error.name) + ': ' + error.message);
  console.error('Check MODEL_PROTOCOL, MODEL_ENDPOINT, MODEL_NAME and that your local server is running.');
  process.exitCode = 1;
}
