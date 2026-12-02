import { runModelRecovery } from './model-recovery.mjs';

const protocol = process.env.MODEL_PROTOCOL || 'ollama';
const endpoint = process.env.MODEL_ENDPOINT ||
  (protocol === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1');

try {
  await runModelRecovery({
    protocol,
    endpoint,
    model: process.env.MODEL_NAME,
    timeoutMs: Number(process.env.MODEL_TIMEOUT_MS || 180_000),
  });
} catch (error) {
  console.error('\nFAIL: ' + (error.code || error.name) + ': ' + error.message);
  console.error('Check MODEL_PROTOCOL, MODEL_ENDPOINT, MODEL_NAME and that your local server is running.');
  process.exitCode = 1;
}
