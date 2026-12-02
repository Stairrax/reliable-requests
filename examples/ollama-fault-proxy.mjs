import { createOneShotLocalFaultProxy } from './local-fault-proxy.mjs';

export function createOneShotOllamaFaultProxy(options = {}) {
  return createOneShotLocalFaultProxy({ ...options, protocol: 'ollama' });
}
