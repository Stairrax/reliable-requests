import { reliableRequest, HttpError, RequestTimeoutError, DEFAULT_ERROR_BODY_TIMEOUT_MS, validateErrorBodyTimeoutMs } from './index.js';
import { createLineParser, createSseParser, StreamLineTooLongError, StreamEventTooLongError } from './sse.js';
import { parseEndpoint, isLoopback } from './endpoint.js';
import { parseEvent, openaiChoice, ollamaMessage, InvalidStreamEventError } from './stream-events.js';
import {
  isRetryableStatus,
  defaultShouldRetryError,
  retryDelayMs,
  pause,
  abortError,
  discardResponse,
} from './retry.js';

export { InvalidStreamEventError, StreamLineTooLongError, StreamEventTooLongError };

export class StreamTimeoutError extends Error {
  constructor(phase, timeoutMs) {
    super(phase === 'first-text'
      ? 'No model text arrived within ' + timeoutMs + ' ms'
      : 'No further model text arrived within ' + timeoutMs + ' ms');
    this.name = 'StreamTimeoutError';
    this.code = 'STREAM_TIMEOUT';
    this.phase = phase;
    this.timeoutMs = timeoutMs;
  }
}

export class StreamInterruptedError extends Error {
  constructor(message = 'The model stream ended before completion') {
    super(message);
    this.name = 'StreamInterruptedError';
    this.code = 'STREAM_INTERRUPTED';
  }
}

export class ModelRedirectError extends Error {
  constructor() {
    super('Model endpoint redirects are not supported');
    this.name = 'ModelRedirectError';
    this.code = 'MODEL_REDIRECT';
  }
}

export class UnsupportedModelOutputError extends Error {
  constructor() {
    super('Tool calls are not supported by this text-only API');
    this.name = 'UnsupportedModelOutputError';
    this.code = 'UNSUPPORTED_MODEL_OUTPUT';
  }
}

const DEFAULT_MAX_LINE_CHARS = 262_144;
const HARD_MAX_LINE_CHARS = 4_194_304;
const MAX_DECODE_CHUNK_BYTES = 16 * 1024;

export const asyncDelivery = Symbol('asyncDelivery');

function waitForAbortable(signal, operation) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      settle(value);
    };
    const onAbort = () => finish(reject, signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      Promise.resolve(operation()).then(
        value => finish(resolve, value),
        error => finish(reject, error),
      );
    } catch (error) {
      finish(reject, error);
    }
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TOOL_FINISH_REASONS = new Set(['tool_calls', 'function_call']);
const OPENAI_NUMBER_PARAMS = new Set([
  'temperature', 'top_p', 'max_tokens', 'max_completion_tokens',
  'seed', 'frequency_penalty', 'presence_penalty',
]);
const OPENAI_PARAMS = new Set([...OPENAI_NUMBER_PARAMS, 'stop', 'logit_bias']);
const OLLAMA_PARAMS = new Set(['options', 'keep_alive']);

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function snapshotRequestParams(params, protocol) {
  if (!isPlainRecord(params)) throw new TypeError('requestParams must be a plain object');
  const allowed = protocol === 'openai' ? OPENAI_PARAMS : OLLAMA_PARAMS;
  const checkKeys = value => {
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) throw new TypeError('requestParams contains an unsupported field for this protocol');
    }
  };
  checkKeys(params);
  const snapshot = JSON.parse(JSON.stringify(params, (_, value) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        Array.isArray(value) || isPlainRecord(value)) return value;
    throw new TypeError('requestParams must contain only JSON-compatible values');
  }));
  if (!isPlainRecord(snapshot)) throw new TypeError('requestParams must serialize to an object');
  checkKeys(snapshot);
  for (const [key, value] of Object.entries(snapshot)) {
    if (OPENAI_NUMBER_PARAMS.has(key) && typeof value !== 'number') {
      throw new TypeError('numeric generation parameters must be finite numbers');
    }
    if (key === 'stop' && typeof value !== 'string' &&
        !(Array.isArray(value) && value.every(item => typeof item === 'string'))) {
      throw new TypeError('stop must be a string or an array of strings');
    }
    if (key === 'logit_bias' && (!isPlainRecord(value) ||
        !Object.values(value).every(item => typeof item === 'number'))) {
      throw new TypeError('logit_bias must be an object with numeric values');
    }
    if (key === 'options' && !isPlainRecord(value)) throw new TypeError('Ollama options must be an object');
    if (key === 'keep_alive' && typeof value !== 'string' && typeof value !== 'number') {
      throw new TypeError('keep_alive must be a string or a number');
    }
  }
  return snapshot;
}

function interruptedResponse(response, sawText) {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (!sawText && (mediaType === 'application/json' || mediaType?.endsWith('+json'))) {
    return new StreamInterruptedError('The model stream ended before completion; the server may have returned a non-streaming JSON response. Check that stream: true is supported.');
  }
  return new StreamInterruptedError();
}

function isRedirect(response) {
  return response.redirected ||
    response.type === 'opaqueredirect' ||
    REDIRECT_STATUSES.has(response.status);
}

function readOpenAIEvent(text) {
  if (text === '[DONE]') return { done: true };

  const choice = openaiChoice(parseEvent(text, 'openai'));
  const delta = choice?.delta;
  if (delta?.tool_calls?.length || delta?.function_call ||
      TOOL_FINISH_REASONS.has(choice?.finish_reason)) {
    throw new UnsupportedModelOutputError();
  }

  return { content: delta?.content, finishReason: choice?.finish_reason };
}

function readOllamaEvent(text) {
  const event = parseEvent(text, 'ollama');
  const message = ollamaMessage(event);
  if (message?.tool_calls?.length) throw new UnsupportedModelOutputError();

  return {
    content: message?.content,
    finishReason: event.done_reason,
    done: event.done === true,
  };
}

async function readStream(response, {
  protocol,
  signal,
  onText,
  maxLineChars,
  maxEventChars,
  markNetworkError,
  checkDeadline,
  deliver,
  onTextArrived,
}) {
  if (!response.body) throw new StreamInterruptedError('The response has no stream');

  const reader = response.body.getReader();
  const cancelReader = () => {
    if (!deliver) {
      reader.cancel().catch(() => {});
      return;
    }
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
  };
  signal.addEventListener('abort', cancelReader, { once: true });

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const decode = (bytes, options) => {
    try {
      return decoder.decode(bytes, options);
    } catch {
      throw new InvalidStreamEventError(protocol, 'UTF-8');
    }
  };
  const readEvent = protocol === 'openai' ? readOpenAIEvent : readOllamaEvent;
  let complete = false;
  let sawText = false;
  let finishReason = null;
  const batch = deliver ? [] : null;

  function onLine(raw) {
    checkDeadline();
    const text = raw.trim();
    if (!text) return;

    const event = readEvent(text);
    if (typeof event.finishReason === 'string') finishReason = event.finishReason;
    if (typeof event.content === 'string' && event.content) {
      sawText = true;
      if (deliver) {
        onTextArrived();
        batch.push(event.content);
      } else {
        onText(event.content);
      }
    }
    if (event.done) {
      complete = true;
      return false;
    }
  }

  const parser = protocol === 'openai'
    ? createSseParser({ maxLineChars, maxEventChars, onData: onLine })
    : createLineParser({ maxLineChars, onLine });

  const parseBatch = async parse => {
    let failed = false;
    let failure;
    try {
      parse();
    } catch (error) {
      failed = true;
      failure = error;
    }
    if (batch.length) await deliver(batch.splice(0), signal);
    if (failed) throw failure;
  };

  try {
    while (!complete) {
      let chunk;
      try {
        chunk = deliver
          ? await waitForAbortable(signal, () => reader.read())
          : await reader.read();
      } catch (error) {
        if (!deliver || !signal.aborted) markNetworkError('read');
        throw error;
      }

      checkDeadline();
      if (signal.aborted) throw abortError();
      const { value, done } = chunk;

      if (done) {
        let trailing;
        try {
          trailing = decoder.decode();
        } catch {
          throw new StreamInterruptedError('The model stream ended in an incomplete UTF-8 character');
        }
        if (deliver) {
          await parseBatch(() => {
            parser.push(trailing);
            parser.finish(protocol === 'ollama');
          });
        } else {
          parser.push(trailing);
          parser.finish(protocol === 'ollama');
        }
        break;
      }

      for (let offset = 0; offset < value.byteLength && !complete; offset += MAX_DECODE_CHUNK_BYTES) {
        checkDeadline();
        const bytes = value.subarray(offset, offset + MAX_DECODE_CHUNK_BYTES);
        if (deliver) await parseBatch(() => parser.push(decode(bytes, { stream: true })));
        else parser.push(decode(bytes, { stream: true }));
      }
    }

    checkDeadline();
    if (!complete) throw interruptedResponse(response, sawText);
    return finishReason;
  } finally {
    signal.removeEventListener('abort', cancelReader);
    cancelReader();
    try { reader.releaseLock(); } catch {}
  }
}

function shouldRetryStream(error, attempt, networkPhase, shouldRetryError) {
  if (error instanceof StreamTimeoutError ||
      error instanceof ModelRedirectError ||
      error instanceof UnsupportedModelOutputError ||
      error instanceof InvalidStreamEventError ||
      error instanceof StreamLineTooLongError ||
      error instanceof StreamEventTooLongError) return false;
  if (error instanceof HttpError) return isRetryableStatus(error.status);
  if (error instanceof StreamInterruptedError) return true;
  if (networkPhase === null) return false;

  return shouldRetryError(error, {
    attempt,
    method: 'POST',
    phase: networkPhase,
  }) === true;
}

/**
 * Retry a text-only local model generation, including a partially delivered stream.
 * onEvent receives attempt, delta, reset, retry, and done events.
 */
export async function streamLocalChat({
  endpoint,
  protocol = 'openai',
  model,
  messages,
  requestParams = {},
  timeoutMs = 120_000,
  firstTextTimeoutMs,
  idleTimeoutMs,
  retries = 2,
  errorBodyTimeoutMs = DEFAULT_ERROR_BODY_TIMEOUT_MS,
  signal,
  onEvent,
  [asyncDelivery]: deliverEvent,
  headers,
  fetchImpl = globalThis.fetch,
  shouldRetryError = defaultShouldRetryError,
  allowRemoteRetries = false,
  maxLineChars = DEFAULT_MAX_LINE_CHARS,
  maxEventChars = maxLineChars,
} = {}) {
  if (protocol !== 'openai' && protocol !== 'ollama') throw new TypeError('protocol must be openai or ollama');
  if (!model || typeof model !== 'string') throw new TypeError('model is required');
  if (!Array.isArray(messages) || !messages.every(m => typeof m?.role === 'string' && typeof m?.content === 'string')) {
    throw new TypeError('messages must contain text-only role/content pairs');
  }
  if (typeof onEvent !== 'function') throw new TypeError('onEvent is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new RangeError('invalid timeoutMs');
  for (const [name, value] of Object.entries({ firstTextTimeoutMs, idleTimeoutMs })) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)) {
      throw new RangeError(name + ' must be a positive integer no greater than 2147483647');
    }
  }
  if (!Number.isSafeInteger(retries) || retries < 0) throw new RangeError('invalid retries');
  validateErrorBodyTimeoutMs(errorBodyTimeoutMs);
  if (!Number.isSafeInteger(maxLineChars) || maxLineChars < 1 || maxLineChars > HARD_MAX_LINE_CHARS) {
    throw new RangeError('maxLineChars must be an integer between 1 and 4194304');
  }
  if (!Number.isSafeInteger(maxEventChars) || maxEventChars < 1 || maxEventChars > HARD_MAX_LINE_CHARS) {
    throw new RangeError('maxEventChars must be an integer between 1 and 4194304');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (typeof shouldRetryError !== 'function') throw new TypeError('shouldRetryError must be a function');
  const url = parseEndpoint(endpoint);
  if (url.href.includes('#')) throw new TypeError('endpoint must not contain a fragment');
  if (retries > 0 && !isLoopback(url) && !allowRemoteRetries) {
    throw new Error('Retries for remote servers require allowRemoteRetries: true');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (protocol === 'ollama') {
    url.pathname = path + '/api/chat';
  } else {
    const versionPath = path.endsWith('/v1') ? path : path + '/v1';
    url.pathname = versionPath + '/chat/completions';
  }
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  const payload = { ...snapshotRequestParams(requestParams, protocol), model, messages, stream: true };
  if (protocol === 'openai') payload.n = 1;
  const body = JSON.stringify(payload);
  const controller = new AbortController();
  let expired = false;
  let callerCancelled = false;
  const callerAbort = () => {
    if (controller.signal.aborted) return;
    callerCancelled = true;
    controller.abort(signal.reason);
  };
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener('abort', callerAbort, { once: true });
  const started = performance.now();
  const timer = setTimeout(() => {
    if (callerCancelled) return;
    expired = true;
    controller.abort();
  }, timeoutMs);
  const remainingMs = () => timeoutMs - (performance.now() - started);
  let phaseTimer;
  let phaseDeadline = null;
  let phaseFailure;
  let phase;
  let phaseLimit;
  const clearPhase = () => {
    clearTimeout(phaseTimer);
    phaseDeadline = null;
  };
  const expirePhase = () => {
    if (controller.signal.aborted || phaseDeadline === null) return;
    const remaining = phaseDeadline - performance.now();
    if (remaining > 0) {
      phaseTimer = setTimeout(expirePhase, Math.ceil(remaining));
      return;
    }
    phaseFailure = new StreamTimeoutError(phase, phaseLimit);
    clearPhase();
    controller.abort();
  };
  const armPhase = (name, limit) => {
    clearPhase();
    if (limit === undefined) return;
    phase = name;
    phaseLimit = limit;
    phaseDeadline = performance.now() + limit;
    phaseTimer = setTimeout(expirePhase, limit);
  };
  const checkDeadline = () => {
    if (callerCancelled) throw signal.reason;
    if (expired || remainingMs() <= 0) {
      expired = true;
      controller.abort();
      throw new RequestTimeoutError(timeoutMs);
    }
    if (phaseFailure) throw phaseFailure;
    if (controller.signal.aborted) throw abortError();
    if (phaseDeadline !== null && performance.now() >= phaseDeadline) {
      expirePhase();
      if (phaseFailure) throw phaseFailure;
    }
  };
  const suspendPhase = () => {
    const remaining = phaseDeadline === null ? null : phaseDeadline - performance.now();
    clearPhase();
    return () => {
      if (remaining === null || controller.signal.aborted) return;
      phaseDeadline = performance.now() + remaining;
      phaseTimer = setTimeout(expirePhase, Math.max(0, Math.ceil(remaining)));
    };
  };
  let callbackFailed = false;
  const emit = event => {
    checkDeadline();
    try {
      onEvent(event);
    } catch (error) {
      callbackFailed = true;
      throw error;
    }
  };
  const emitAsync = async (event, deliverySignal = controller.signal) => {
    checkDeadline();
    try {
      await waitForAbortable(deliverySignal, () => deliverEvent(event, deliverySignal));
    } catch (error) {
      if (controller.signal.aborted) checkDeadline();
      if (!deliverySignal.aborted) callbackFailed = true;
      throw error;
    }
    checkDeadline();
  };
  try {
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      checkDeadline();
      let partial = false;
      let networkPhase = null;
      if (deliverEvent) await emitAsync({ type: 'attempt', attempt });
      else emit({ type: 'attempt', attempt });
      let readTask;
      try {
        checkDeadline();
        armPhase('first-text', firstTextTimeoutMs);
        const remaining = Math.max(1, Math.ceil(remainingMs()));
        const finishReason = await reliableRequest(url, {
          method: 'POST',
          body,
          headers: requestHeaders,
          retries: 0,
          errorBodyTimeoutMs,
          redirect: 'manual',
          timeoutMs: remaining,
          signal: controller.signal,
          fetchImpl: async (...args) => {
            let response;
            try {
              response = await fetchImpl(...args);
            } catch (error) {
              networkPhase = 'fetch';
              throw error;
            }
            if (isRedirect(response)) {
              discardResponse(response);
              throw new ModelRedirectError();
            }
            return response;
          },
          consume: (response, readSignal) => {
            readTask = readStream(response, {
              protocol,
              signal: readSignal,
              maxLineChars,
              maxEventChars,
              checkDeadline,
              markNetworkError: phase => { networkPhase = phase; },
              onText(text) {
                checkDeadline();
                armPhase('idle', idleTimeoutMs);
                partial = true;
                emit({ type: 'delta', attempt, text });
              },
              onTextArrived: deliverEvent ? () => armPhase('idle', idleTimeoutMs) : undefined,
              deliver: deliverEvent ? async (texts, readSignal) => {
                checkDeadline();
                const resume = suspendPhase();
                try {
                  for (const text of texts) {
                    partial = true;
                    await emitAsync({ type: 'delta', attempt, text }, readSignal);
                  }
                } finally {
                  resume();
                }
              } : undefined,
            });
            return readTask;
          },
        });
        checkDeadline();
        clearPhase();
        const completion = finishReason === null ? {} : { finishReason };
        if (deliverEvent) await emitAsync({ type: 'done', attempt, ...completion });
        else emit({ type: 'done', attempt, ...completion });
        return { attempts: attempt, ...completion };
      } catch (error) {
        if (deliverEvent && readTask) await readTask.catch(() => {});
        try {
          if (callbackFailed) throw error;
          if (callerCancelled) throw signal.reason;
          checkDeadline();
          if (error instanceof RequestTimeoutError) {
            if (networkPhase !== null) throw error;
            throw new RequestTimeoutError(timeoutMs);
          }
        } finally {
          clearPhase();
        }
        if (attempt > retries || error?.name === 'AbortError') throw error;
        const retryable = shouldRetryStream(error, attempt, networkPhase, shouldRetryError);
        checkDeadline();
        if (!retryable) throw error;

        const response = error instanceof HttpError ? error.response : undefined;
        if (response) void error.discardBody().catch(() => {});
        const delayMs = retryDelayMs({ attempt, response, remainingMs: remainingMs() });
        if (delayMs === null) {
          throw new RequestTimeoutError(timeoutMs, 'Retry delay cannot fit within the ' + timeoutMs + ' ms total timeout');
        }
        if (deliverEvent) await emitAsync({ type: 'retry', attempt, error, partial, delayMs });
        else emit({ type: 'retry', attempt, error, partial, delayMs });
        checkDeadline();
        try {
          await pause(delayMs, controller.signal);
        } catch (waitError) {
          if (callerCancelled) throw signal.reason;
          if (expired) throw new RequestTimeoutError(timeoutMs);
          throw waitError;
        }
        checkDeadline();
        if (partial) {
          if (deliverEvent) await emitAsync({ type: 'reset', attempt: attempt + 1 });
          else emit({ type: 'reset', attempt: attempt + 1 });
        }
      }
    }
  } finally {
    clearPhase();
    clearTimeout(timer);
    signal?.removeEventListener('abort', callerAbort);
    controller.abort();
  }
}

export async function collectText(options) {
  if (options?.onEvent !== undefined) throw new TypeError('collectText does not accept onEvent');
  const chunks = [];
  await streamLocalChat({
    ...options,
    onEvent(event) {
      if (event.type === 'reset') chunks.length = 0;
      if (event.type === 'delta') chunks.push(event.text);
    },
  });
  return chunks.join('');
}
