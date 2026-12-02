import { runModelRecovery } from './model-recovery.mjs';

const model = process.env.MODEL_NAME || 'qwen2.5:0.5b';
const timeoutMs = Number(process.env.MODEL_TIMEOUT_MS || 180_000);
const ollamaUrl = process.env.OLLAMA_ENDPOINT || 'http://127.0.0.1:11434';

async function main() {
  const base = new URL(ollamaUrl);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('This test only supports Ollama running at 127.0.0.1');
  }
  base.pathname = base.pathname.replace(/\/+$/, '') + '/api/tags';
  const health = base;
  try {
    const response = await fetch(health, { signal: AbortSignal.timeout(4000), redirect: 'error' });
    if (!response.ok) throw new Error('Ollama returned HTTP ' + response.status);
    const listing = await response.json();
    const installed = listing.models?.map(item => item.name) || [];
    if (!installed.includes(model)) {
      throw new Error('Model "' + model + '" is not installed. Try: ollama list');
    }
  } catch (error) {
    throw new Error('Local Ollama check failed: ' + error.message);
  }

  await runModelRecovery({ protocol: 'ollama', endpoint: ollamaUrl, model, timeoutMs });
}

try {
  await main();
} catch (error) {
  console.error('\nFAIL: ' + (error.code || error.name) + ': ' + error.message);
  console.error('Check that Ollama is running and the model is installed (ollama list).');
  process.exitCode = 1;
}
