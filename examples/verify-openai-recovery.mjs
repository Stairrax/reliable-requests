import { createOneShotLocalFaultProxy } from './local-fault-proxy.mjs';
import { streamLocalChat } from '../src/local-chat.js';

async function main() {
  const model = process.env.MODEL_NAME;
  if (!model) throw new Error('Set MODEL_NAME to the exact loaded model ID');
  const upstream = process.env.MODEL_ENDPOINT || 'http://127.0.0.1:1234/v1';
  const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS || 180_000);
  const proxy = await createOneShotLocalFaultProxy({ protocol: 'openai', upstream });
  let visible = '';
  const events = [];
  try {
    const result = await streamLocalChat({
      endpoint: proxy.endpoint,
      protocol: 'openai',
      model,
      messages: [{ role: 'user', content: 'Explain in three short sentences why reliable streaming matters.' }],
      headers: { 'x-rr-test-token': proxy.token },
      timeoutMs,
      retries: 1,
      onEvent(event) {
        events.push(event.type === 'delta' ? 'delta:' + event.attempt : event.type + ':' + event.attempt);
        if (event.type === 'delta') visible += event.text;
        if (event.type === 'reset') visible = '';
        if (event.type !== 'delta') console.log(event.type + ' ' + event.attempt);
      },
    });
    const stats = proxy.snapshot();
    const reset = events.indexOf('reset:2');
    const fresh = events.indexOf('delta:2');
    if (result.attempts !== 2 || stats.requests !== 2 || stats.forcedCuts !== 1 ||
        stats.forwardedTextEvents !== 1 || events.filter(e => e === 'retry:1').length !== 1 ||
        events.filter(e => e === 'reset:2').length !== 1 || events.indexOf('delta:1') < 0 ||
        reset <= events.indexOf('delta:1') || fresh <= reset || events.at(-1) !== 'done:2' ||
        !visible.trim()) throw new Error('Unexpected recovery sequence: ' + events.join(', '));
    console.log('\nFinal answer:\n' + visible);
    console.log('\nPASS: 2 attempts, 1 TCP cut, 1 retry, 1 reset.');
    console.log('Endpoint: ' + upstream + '; model: ' + model);
    console.log('Finish reason: ' + (result.finishReason ?? 'not reported'));
  } finally {
    await proxy.close();
  }
}

try {
  await main();
} catch (error) {
  console.error('FAIL: ' + (error.code || error.name) + ': ' + error.message);
  process.exitCode = 1;
}
