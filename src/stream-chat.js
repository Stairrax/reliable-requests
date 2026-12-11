import { asyncDelivery, streamLocalChat } from './local-chat.js';

const end = () => ({ done: true, value: undefined });

export function streamChat(options) {
  const controller = new AbortController();
  const waiters = [];
  let caller;
  let listening = false;
  let started = false;
  let closed = false;
  let finished = false;
  let failure;
  let slot;
  let run;

  const forward = () => controller.abort(caller.reason);
  const cleanup = () => {
    if (listening) caller.removeEventListener('abort', forward);
    listening = false;
  };
  const settleWaiters = () => {
    if (failure && waiters.length) {
      const { reason } = failure;
      failure = undefined;
      waiters.shift().reject(reason);
    }
    while (waiters.length) waiters.shift().resolve(end());
  };
  const finish = (failed, reason) => {
    cleanup();
    finished = true;
    if (closed) return;
    if (failed) failure = { reason };
    settleWaiters();
  };
  const deliver = (event, signal) => {
    if (signal.aborted) throw signal.reason;
    if (closed) throw controller.signal.reason;
    const waiter = waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value: event });
      return;
    }
    return new Promise((resolve, reject) => {
      const release = (settle, value) => {
        signal.removeEventListener('abort', onAbort);
        slot = undefined;
        settle(value);
      };
      const onAbort = () => release(reject, signal.reason);
      slot = { event, take: () => release(resolve) };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  };
  const start = () => {
    started = true;
    try {
      if (options?.onEvent !== undefined) throw new TypeError('streamChat does not accept onEvent');
      caller = options?.signal;
      if (caller?.aborted) forward();
      else if (caller) {
        caller.addEventListener('abort', forward, { once: true });
        listening = true;
      }
      run = streamLocalChat({ ...options, signal: controller.signal, onEvent() {}, [asyncDelivery]: deliver }).then(
        () => finish(false),
        reason => finish(true, reason),
      );
    } catch (reason) {
      finish(true, reason);
    }
  };
  const close = async () => {
    if (!closed) {
      closed = true;
      failure = undefined;
      controller.abort(new DOMException('The iterator was closed', 'AbortError'));
      settleWaiters();
    }
    await run;
    return end();
  };

  return {
    [Symbol.asyncIterator]() { return this; },
    next() {
      if (closed) return Promise.resolve(end());
      if (slot) {
        const { event, take } = slot;
        take();
        return Promise.resolve({ done: false, value: event });
      }
      if (finished) {
        if (failure) {
          const { reason } = failure;
          failure = undefined;
          return Promise.reject(reason);
        }
        return Promise.resolve(end());
      }
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
        if (!started) start();
      });
    },
    return: close,
    async throw(reason) {
      await close();
      throw reason;
    },
  };
}
