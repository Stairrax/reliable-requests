import {
  isRetryableStatus,
  defaultShouldRetryError,
  retryDelayMs,
  pause,
  discardResponse,
} from './retry.js';

/**
 * A small fetch wrapper with one deadline across attempts and response consumption.
 * Requires global fetch, AbortController, and DOMException (modern browsers and Node 18+).
 */
export class RequestTimeoutError extends Error {
  constructor(timeoutMs, message = `Request exceeded the ${timeoutMs} ms total timeout`) {
    super(message);
    this.name = 'RequestTimeoutError';
    this.code = 'REQUEST_TIMEOUT';
    this.timeoutMs = timeoutMs;
  }
}

export const DEFAULT_ERROR_BODY_TIMEOUT_MS = 5_000;

export function validateErrorBodyTimeoutMs(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) {
    throw new RangeError('errorBodyTimeoutMs must be an integer between 0 and 2147483647');
  }
}

export class HttpError extends Error {
  #bodyTimer;

  constructor(response, attempts, errorBodyTimeoutMs = 0) {
    super(`HTTP ${response.status} ${response.statusText || ''}`.trim());
    this.name = 'HttpError';
    this.code = 'HTTP_ERROR';
    this.status = response.status;
    this.response = response;
    this.attempts = attempts;
    validateErrorBodyTimeoutMs(errorBodyTimeoutMs);
    if (errorBodyTimeoutMs > 0 && response.body && !response.bodyUsed && !response.body.locked) {
      this.#bodyTimer = setTimeout(() => {
        this.#bodyTimer = undefined;
        if (!response.bodyUsed && !response.body.locked) discardResponse(response);
      }, errorBodyTimeoutMs);
      this.#bodyTimer.unref?.();
    }
  }

  async discardBody() {
    clearTimeout(this.#bodyTimer);
    this.#bodyTimer = undefined;
    await this.response.body?.cancel();
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD']);

function validateNativeFetchUrl(input) {
  let url;
  try {
    const base = globalThis.document?.baseURI ?? globalThis.location?.href;
    url = new URL(input, base);
  } catch {
    throw new TypeError('input must be a valid URL for this fetch environment');
  }
  if (url.username || url.password) throw new TypeError('fetch URL must not contain credentials');
}

/**
 * @param {string|URL} input URL to fetch. Request objects are deliberately unsupported.
 * @param {object} options fetch options plus timeoutMs, retries, consume, fetchImpl, shouldRetryError.
 * @returns {Promise<Response|unknown>} Response, or the result of consume(response, signal).
 */
export async function reliableRequest(input, options = {}) {
  const {
    timeoutMs = 30_000,
    retries = 2,
    errorBodyTimeoutMs = DEFAULT_ERROR_BODY_TIMEOUT_MS,
    consume,
    fetchImpl = globalThis.fetch,
    shouldRetryError = defaultShouldRetryError,
    signal: callerSignal,
    ...init
  } = options;
  if (typeof input !== 'string' && !(input instanceof URL)) throw new TypeError('input must be a URL string or URL');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new RangeError('timeoutMs must be a positive integer');
  if (!Number.isSafeInteger(retries) || retries < 0) throw new RangeError('retries must be a non-negative integer');
  validateErrorBodyTimeoutMs(errorBodyTimeoutMs);
  if (consume !== undefined && typeof consume !== 'function') throw new TypeError('consume must be a function');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (fetchImpl === globalThis.fetch) validateNativeFetchUrl(input);
  if (typeof shouldRetryError !== 'function') throw new TypeError('shouldRetryError must be a function');
  const method = String(init.method || 'GET').toUpperCase();
  const canRetry = SAFE_METHODS.has(method);
  const controller = new AbortController();
  let rejectStopped;
  const stopped = new Promise((_, reject) => { rejectStopped = reject; });
  let finished = false;
  const stop = (error) => {
    if (finished) return;
    finished = true;
    rejectStopped(error);
    controller.abort(error);
  };
  const onCallerAbort = () => stop(callerSignal.reason);
  if (callerSignal?.aborted) throw callerSignal.reason;
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const started = performance.now();
  const remaining = () => timeoutMs - (performance.now() - started);
  const timer = setTimeout(() => stop(new RequestTimeoutError(timeoutMs)), timeoutMs);
  const checkDeadline = () => {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (remaining() <= 0) {
      stop(new RequestTimeoutError(timeoutMs));
      throw controller.signal.reason;
    }
  };
  const waitToRetry = async (attempt, response) => {
    checkDeadline();
    const delay = retryDelayMs({ attempt, response, remainingMs: remaining() });
    if (delay === null) {
      stop(new RequestTimeoutError(timeoutMs, 'Retry delay cannot fit within the ' + timeoutMs + ' ms total timeout'));
      throw controller.signal.reason;
    }
    await pause(delay, controller.signal);
  };
  const run = async () => {
    for (let attempt = 1; ; attempt++) {
      checkDeadline();
      let response;
      try {
        response = await fetchImpl(input, { ...init, method, signal: controller.signal });
      } catch (error) {
        checkDeadline();
        if (!canRetry || attempt > retries) throw error;
        if (error?.name === 'AbortError' || error instanceof RequestTimeoutError) throw error;
        if (shouldRetryError(error, { attempt, method, phase: 'fetch' }) !== true) throw error;
        await waitToRetry(attempt);
        continue;
      }
      if (controller.signal.aborted || remaining() <= 0) {
        discardResponse(response);
        checkDeadline();
      }
      if (!response.ok) {
        if (!canRetry || attempt > retries || !isRetryableStatus(response.status)) {
          throw new HttpError(response, attempt, errorBodyTimeoutMs);
        }
        discardResponse(response);
        await waitToRetry(attempt, response);
        continue;
      }
      const value = consume ? await consume(response, controller.signal) : response;
      checkDeadline();
      return value;
    }
  };
  try {
    return await Promise.race([run(), stopped]);
  } finally {
    finished = true;
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}
