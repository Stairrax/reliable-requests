import { createOneShotModelFaultProxy } from './model-fault-proxy.mjs';

export function createOneShotOllamaFaultProxy(options = {}) {
  return createOneShotModelFaultProxy({ ...options, protocol: 'ollama' });
}
