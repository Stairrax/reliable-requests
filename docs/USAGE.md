> Detailed documentation preserved from the initial development phase. Run commands from the repository root.

# Complete usage guide for reliable-requests

[![Node tests](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml/badge.svg?branch=main) ](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml)
![Node 18+](https://img.shields.io/badge/Node.js-18%2B-3cba83)
[![MIT](https://img.shields.io/badge/license-MIT-8bc4ef)](../LICENSE)

**Recover from interrupted local AI streams without mixing two different answers.**

A small, dependency-free JavaScript toolkit for Node.js 18+ and modern browsers. Built for text generation with Ollama, LM Studio, and llama.cpp. Works with any compatible installed model, including Qwen.

## Try the visual demo

```bash
npm run demo
```

Open **http://127.0.0.1:4173**. Choose **Simulate interruption** (default), click **Start stream**, and watch the partial answer get discarded before a fresh one appears. **No neural model, GPU, or internet required** for this simulation.

Switch to **Live local model** after starting Ollama, LM Studio, or llama.cpp. The demo runs in your browser and connects to your own local model directly, so the model server must allow the page origin through CORS. The static demo server neither stores messages nor proxies requests. The live demo accepts loopback endpoints only.

## How recovery works

```mermaid
flowchart LR
    A[Start generation] --> B{Stream completed?}
    B -->|Yes| C[Done]
    B -->|Interrupted| D{Retry budget left?}
    D -->|No| E[Report error]
    D -->|Yes| F[Retry and emit reset]
    F --> G[Discard partial answer]
    G --> A
```

**Important:** restarting is not continuing the same generation. The model might produce different words. The library emits `reset` so callers **replace**, not append to, the interrupted response. Only text-only requests are supported; tool calls are not automatically executed.

## Four ways to try it

| Goal | Command |
| --- | --- |
| Run unit + real HTTP fault tests | `npm test` |
| Open the interactive browser demo | `npm run demo` |
| Test an installed Ollama model | `MODEL_NAME=qwen2.5:0.5b npm run test:model` |
| Test a forced real Ollama disconnect | `MODEL_NAME=qwen2.5:0.5b npm run test:ollama:recovery` |

The model name shown is an example: install a model with Ollama first, or use a model already present. For OpenAI-compatible local servers, see the [real-model instructions](#test-on-a-real-model-optional). On Windows PowerShell, use the environment-variable examples in that section.

## Collect a complete answer (upcoming 0.4.0)

`collectText(options)` accepts the same options as `streamLocalChat` except `onEvent` and resolves to a string. This is available in the development branch, not in npm 0.3.1.

```js
import { collectText } from 'reliable-requests';

const answer = await collectText({
  endpoint: 'http://127.0.0.1:11434',
  protocol: 'ollama',
  model: 'qwen2.5:0.5b',
  messages: [{ role: 'user', content: 'Hello!' }],
});
```

Only the final successful generation is returned; each reset discards the previous partial text. A valid completion without text returns an empty string. A terminal failure rejects with the original error or cancellation reason, without adding properties or returning partial text. Completion metadata (including a length-limited finish reason) is not returned: use streamLocalChat when that matters. The helper accumulates the complete answer in memory; for very long outputs, use the event API and set suitable server-side output limits.

## Consume events with for-await (upcoming 0.4.0)

Use `streamChat` for asynchronous consumption. It accepts the same options as `streamLocalChat` except `onEvent`. It is not available in npm 0.3.1.

```js
import { streamChat } from 'reliable-requests';

const controller = new AbortController();
let shown = '';

for await (const event of streamChat({
  endpoint: 'http://localhost:11434',
  protocol: 'ollama',
  model: 'qwen2.5:0.5b',
  messages: [{ role: 'user', content: 'Explain recursion simply.' }],
  signal: controller.signal,
})) {
  if (event.type === 'reset') shown = '';
  if (event.type === 'delta') shown += event.text;
  if (event.type === 'done') console.log(event.finishReason);
}
```

An early break automatically closes the iterator. If driving it manually, use `await iterator.return()` when stopping. Use the caller controller to cancel from outside the loop. The total deadline includes consumer wait time; the idle clock is paused during blocked batch delivery. Phase timeouts do not bound a stalled consumer. An abandoned iterator can keep an HTTP connection and Node.js deadline timers alive until the total timeout (120 seconds by default); close or abort it explicitly and choose an appropriate total timeout. Read the [iterator contract](STREAM_CONTRACT.md#async-iterator-contract-upcoming-040) for details.

To exercise the synthetic iterator resource diagnostics from a repository checkout:

```bash
node --expose-gc scripts/verify-stream-chat-stress.mjs
```

The script verifies one million deltas, 10,000 start/return cycles and cancellation of 150 parallel mock streams. It records heap/RSS observations, not a proof of leak freedom or live-model compatibility.

## React integration (upcoming 0.4.0)

This example uses React in the consuming application; the library itself has no React dependency. Run a local model and configure its permitted browser origin first.

```jsx
import { useEffect, useState } from 'react';
import { streamChat } from 'reliable-requests';

export function LocalAnswer({ endpoint, model, prompt }) {
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState('idle');

  useEffect(() => {
    const controller = new AbortController();
    setAnswer('');
    setStatus('streaming');

    async function generate() {
      try {
        for await (const event of streamChat({
          endpoint, protocol: 'ollama', model,
          messages: [{ role: 'user', content: prompt }],
          signal: controller.signal,
          retries: 1,
        })) {
          if (controller.signal.aborted) break;
          if (event.type === 'reset') setAnswer('');
          if (event.type === 'delta') setAnswer(previous => previous + event.text);
          if (event.type === 'done') setStatus('completed');
        }
      } catch {
        if (!controller.signal.aborted) setStatus('failed');
      }
    }

    void generate();
    return () => controller.abort();
  }, [endpoint, model, prompt]);

  return <section><p>{status}</p><pre>{answer}</pre></section>;
}
```

The cleanup aborts the old operation on unmount or changed inputs. Reset replaces the previous text; functional state updates append deltas in order. React Strict Mode may start and clean up effects twice in development. Cancellation is not a guarantee that a model server stops compute immediately. For a manually submitted prompt, start generation only after submission, not on every keystroke. Render model output as text rather than injecting HTML.

### Browser access and remote servers

Use the model server's explicit origin allowlist for a local browser application. A successful OPTIONS request does not guarantee that the actual streamed response passes CORS. See the [CORS diagnostics](MODEL_COMPATIBILITY.md#browser-cors-diagnostics). Do not disable browser security or expose an unauthenticated local server publicly.

For a remote service, keep provider credentials on your trusted backend. Use authentication, fixed upstream destinations, request limits, cancellation forwarding and streaming responses without proxy buffering. Do not build an open URL-forwarding proxy. Remote model retries require explicit opt-in because a new attempt can consume resources or incur charges:

```js
await streamLocalChat({
  endpoint: trustedEndpoint,
  protocol: 'openai',
  model: configuredModel,
  messages,
  headers: { Authorization: 'Bearer ' + serverSideToken },
  retries: 0,
  signal,
  onEvent: handleEvent,
});
```

Run this credential-bearing example on the backend, not in browser JavaScript. Set retries to a positive number with allowRemoteRetries: true only if repeat generation and its costs are acceptable.

### Migrate from npm 0.3.1

The upcoming 0.4.0 retains the callback signature. Keep processing reset before the next attempt's text. Review the [migration notes](../CHANGELOG.md#migration-from-031) for changes to HTTP error body ownership, exact abort reasons and endpoint validation. Choose collectText only when live updates and completion metadata are unnecessary; use streamChat when asynchronous consumption is useful. Neither helper is available in the published 0.3.1 package.

## Local model streams

`streamLocalChat` is the distinctive part of this project: it can restart a **text-only** local-model stream after a partial answer. Before the next attempt it emits `reset`, so the caller replaces the old answer instead of appending a second generation to it. It works with any model name served by Ollama's native chat API or an OpenAI-compatible chat-completions endpoint (for example, LM Studio or llama.cpp). The model does not need to be Qwen.

```js
import { streamLocalChat } from 'reliable-requests';

let shown = '';
await streamLocalChat({
  endpoint: 'http://localhost:11434',
  protocol: 'ollama',
  model: 'qwen2.5:7b',
  messages: [{ role: 'user', content: 'Explain recursion simply.' }],
  timeoutMs: 60_000,
  onEvent(event) {
    if (event.type === 'reset') shown = '';
    if (event.type === 'delta') shown += event.text;
    if (event.type === 'retry') console.log('Restarting generation:', event.error.message);
    if (event.type === 'done') console.log(shown);
  },
});
```

For an OpenAI-compatible local server, set `protocol: 'openai'` (the default) and `endpoint: 'http://localhost:1234/v1'` for LM Studio or your llama.cpp server URL. The function adds `/v1/chat/completions` itself, preserving any proxy path prefix; if the endpoint already ends in `/v1`, it adds only `/chat/completions`. Both protocols preserve endpoint query parameters; URL fragments (including an empty trailing #) are rejected before transport. Prefer headers for authentication because URLs may appear in infrastructure logs. `fetchImpl` and `headers` are optional. `signal` cancels the operation.

The parser limits each NDJSON or SSE protocol line to **262,144 JavaScript characters** by default. This bounds the pending line buffer without limiting the total length of a completed answer. Override with `maxLineChars` (between 1 and 4,194,304), e.g. `maxLineChars: 524288` for an unusually large event. A line exceeding the limit fails with `StreamLineTooLongError` and `code === 'STREAM_LINE_TOO_LONG'`; this is **not automatically retried**. OpenAI-compatible SSE data is dispatched at a blank line, with multiple data fields joined by a newline. LF, CRLF and CR endings, UTF-8 split across chunks, comments and non-data fields are supported. An event without its terminating blank line at EOF is discarded, including an incomplete [DONE] marker; the stream is treated as interrupted. SSE reconnection, Last-Event-ID and server event retry fields are not used: retries restart the model generation. Ollama retains its NDJSON behavior, including a final line without a newline.

### Generation parameters

Pass optional `requestParams` to configure the native model API. OpenAI-compatible servers accept `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, `seed`, `frequency_penalty`, `presence_penalty`, `stop` (string or string array), and `logit_bias` (numeric map). Ollama accepts `options` (a JSON object of native runtime options) and `keep_alive` (string or number).

```js
await streamLocalChat({
  endpoint: 'http://localhost:1234/v1',
  model: 'my-model',
  messages: [{ role: 'user', content: 'Hello' }],
  requestParams: { temperature: 0.7, max_tokens: 512, stop: ['END'] },
  onEvent: handleEvent
});

await streamLocalChat({
  endpoint: 'http://localhost:11434',
  protocol: 'ollama',
  model: 'my-model',
  messages: [{ role: 'user', content: 'Hello' }],
  requestParams: { options: { temperature: 0.7, num_predict: 512 }, keep_alive: '5m' },
  onEvent: handleEvent
});
```

Only the listed protocol-specific top-level fields are accepted; unsupported fields (including model, messages, stream, n and tool/function fields) are rejected before transport. Values must be JSON-compatible and finite; provider-specific ranges and supported options remain the server's responsibility. The library snapshots and serializes the payload once, so retries use the same parameters. Omit requestParams to retain the original request body.

The joined SSE data payload also has a limit, maxEventChars (default: maxLineChars; range 1 to 4,194,304). An oversized event fails with StreamEventTooLongError and code STREAM_EVENT_TOO_LONG, without a retry. Both errors are exported from reliable-requests. These limits describe parser memory, not model token limits.

The callback receives `attempt`, `delta`, `retry`, `reset`, and `done` events. Its work should be synchronous. A retry begins only for a transient HTTP status (429, 500, 502, 503, 504), a retryable fetch or stream-read error, or a stream ending before its completion marker. Malformed protocol events (including invalid UTF-8), unsupported outputs, parser limits and callback errors are not retried. Invalid UTF-8 detected while decoding incoming bytes raises InvalidStreamEventError with field UTF-8 instead of silently replacing damaged bytes. An incomplete UTF-8 character detected only at EOF before completion raises StreamInterruptedError: the connection may have ended prematurely, so the usual retry budget, deadline, cancellation, and remote opt-in rules apply. If text was already emitted, a retry resets it before the next attempt. Known text and completion fields must have valid types; nullable optional text, empty choices and unknown metadata are accepted. OpenAI requests explicitly set n: 1. Only a single choice with index 0 (or an omitted index) is supported per event; multiple choices or a nonzero index raise InvalidStreamEventError, including when different indexes arrive in separate events. Ollama request bodies retain the original fields when requestParams is omitted. Invalid structures raise InvalidStreamEventError (INVALID_STREAM_EVENT), exported from reliable-requests. The monotonic deadline is checked while processing chunks and immediately before invoking event callbacks; synchronous user callbacks cannot be preempted. Some invalid fetch configurations can also raise TypeError; see the shared retry policy below. The same total deadline covers the stream and retry waits. Optional `firstTextTimeoutMs` bounds waiting for the first nonempty text fragment per attempt, and `idleTimeoutMs` bounds waiting after each nonempty fragment, including the final completion marker. Both are off by default. They do not count heartbeat or metadata events as text. A phase timeout rejects with `StreamTimeoutError` (`code: 'STREAM_TIMEOUT'`, `phase: 'first-text' | 'idle'`, `timeoutMs`), without automatic retry or clearing partial text. The existing total deadline remains in effect. See the [stream contract](STREAM_CONTRACT.md) for precise semantics. The function returns `{ attempts }` on success. When the server reports a completion reason, both the result and the `done` event also include `finishReason`: for example, `length` signals an output truncated by a model limit. Servers may omit the reason; its absence is not proof of a complete answer. Tool calls fail with `UnsupportedModelOutputError` rather than being silently discarded. Exceptions from `onEvent` propagate without retrying the model.

A restart runs the model again and may produce different text. Local inference uses extra compute; remote services may charge again. For that reason automatic retries are enabled by default only for loopback addresses. Only HTTP(S) endpoints without URL credentials are accepted. Automatic retries recognize exactly localhost, IPv6 ::1, and normalized IPv4 addresses in 127.0.0.0/8 (not domain names with a similar prefix). To permit retries for a remote endpoint, explicitly set `allowRemoteRetries: true`. Model requests always use redirect: 'manual'; configure the final endpoint directly. An HTTP redirect response (including the browser's opaque redirect response) fails with ModelRedirectError (MODEL_REDIRECT) without retrying or following the target. A browser may still hide some cross-origin/CORS failures behind a generic Fetch TypeError before a response is exposed; such indistinguishable failures remain subject to shouldRetryError. Set shouldRetryError: () => false to disable these transport retries if needed. Custom fetch implementations must honor redirect and signal options; this is a URL policy, not DNS or proxy verification. Ordinary reliableRequest leaves the redirect option to its caller. This is **not** an exactly-once guarantee. This first version accepts text messages only and does not execute model tool calls. Browser apps also need their local server to allow the browser origin through CORS.

## General fetch wrapper

It gives one deadline to the whole operation: attempts, pauses before retries, and response reading **when you provide a `consume` function**. It uses `AbortSignal` for cancellation and retries only `GET` and `HEAD` by default.

The package is published on [npm](https://www.npmjs.com/package/reliable-requests). Install it with `npm install reliable-requests`; see the [installation example](../README.md#use-in-javascript). The package is ESM-only and includes TypeScript declarations. Its public entry is `reliable-requests`; internal `src/` paths are not package exports.

## Try it

```js
import { reliableRequest } from 'reliable-requests';

const user = await reliableRequest('https://example.com/api/user', {
  timeoutMs: 8_000,
  retries: 2,
  consume: response => response.json(),
});
console.log(user);
```

Without `consume`, the function returns a normal `Response` as soon as headers arrive. The deadline then ends, so later reads of `response.body` are **not** covered. Use `consume` whenever the full body or a stream must finish within the deadline.

## Optional stream metrics

Track the connection without changing request or retry behavior. No analytics are sent anywhere; the counters stay in your application.

```js
import { createStreamMetrics } from 'reliable-requests';
import { streamLocalChat } from 'reliable-requests';

const metrics = createStreamMetrics();
try {
  await streamLocalChat({
    endpoint: 'http://127.0.0.1:11434',
    protocol: 'ollama',
    model: 'your-installed-model',
    messages: [{ role: 'user', content: 'Hello!' }],
    onEvent(event) {
      metrics.record(event);
      // Render reset/delta events in your UI here.
    },
  });
} finally {
  metrics.finish();
  console.log(metrics.snapshot());
}
```

Metrics include attempts, retries, resets, text delta events, visible characters after the last reset, total received characters, first-text latency, and elapsed time. **Characters are not tokens**, and these measurements are not benchmarks of model inference speed. Results are read-only snapshots.

## Cancellation

```js
const controller = new AbortController();
const pending = reliableRequest('https://example.com/api/user', {
  signal: controller.signal,
  consume: response => response.text(),
});
controller.abort();
await pending; // rejects with AbortError
```

An already aborted signal sends no request. Both APIs reject with the caller's exact `signal.reason` (including non-Error values); calling `abort()` without an argument produces the platform's standard AbortError. Cancellation also interrupts retry delays and never triggers another attempt. Use the caller's signal to identify cancellation if a custom reason is not an AbortError. A timeout rejects with `RequestTimeoutError` and `code === 'REQUEST_TIMEOUT'`. The wrapper aborts its own fetch signal and rejects on time even if a custom fetch implementation ignores abort. A response that arrives after cancellation or timeout is discarded without calling consume or starting another attempt. Arbitrary custom promises cannot be forcibly stopped: custom fetch implementations and consumers must cooperate with the signal, stop their own side effects and release any readers they hold.

## Streaming

Keep the reader inside `consume` and release it when finished. The wrapper's signal tells you when to stop. This example collects chunks; a UI can process each chunk as it arrives.

```js
const chunks = await reliableRequest('https://example.com/events', {
  timeoutMs: 30_000,
  consume: async (response, signal) => {
    const reader = response.body.getReader();
    const chunks = [];
    const onAbort = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return chunks;
        chunks.push(new TextDecoder().decode(value, { stream: true }));
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }
  },
});
```

The deadline includes the entire stream. If it expires after some chunks were delivered, the promise rejects; those chunks may already have reached your UI. Do not silently retry a partially delivered stream. For SSE, parse events in your consumer and treat a protocol marker such as `[DONE]` according to the server's rules.

## Retry policy and errors

`retries` means additional attempts (default 2); `timeoutMs` defaults to 30,000 ms for `reliableRequest` and 120,000 ms for `streamLocalChat`. In `reliableRequest`, only `GET` and `HEAD` retry. `streamLocalChat` can retry text-generation POST requests under its separate safety policy. A fetch TypeError or HTTP 429, 500, 502, 503, or 504 may retry. HTTP 4xx errors such as 401 and 404 fail immediately. Both APIs use the same exponential backoff with bounded jitter (250 ms initial base, 5 s maximum base). A valid Retry-After value (seconds or HTTP date) is treated as a minimum delay, with small nonnegative jitter; it is never shortened to an earlier retry. Every delay consumes the same total time budget. If the next delay cannot fit, the operation rejects immediately with RequestTimeoutError rather than sending another request.

Both APIs accept an optional synchronous shouldRetryError(error, { attempt, method, phase }) predicate. Return the literal boolean true to retry an eligible transport error; truthy non-boolean values and promises do not enable retries. The default accepts TypeError, which Fetch uses for network failures but also for some invalid request options; browsers do not reliably distinguish them. For example, shouldRetryError: () => false disables transport-error retries. In reliableRequest the predicate is called only for a fetch rejection on GET/HEAD, never for errors in consume. In streamLocalChat it may also receive phase: 'read' for a rejected stream read. It does not override HTTP-status rules, retry budgets, method safety, remote opt-in, or the interrupted-stream policy. It is not called for malformed SSE/NDJSON, callback errors, cancellation, or timeouts. Recognized terminal stream error instances (including redirects, unsupported output and parser limits) also bypass the predicate when raised by a custom transport. Exceptions from the predicate propagate without another attempt. The streaming retry event also exposes delayMs. A RequestTimeoutError from a custom transport is terminal and retains its own diagnostic if the library's deadline has not expired. If an incomplete response has a JSON content type and no emitted text, the interruption message suggests checking streaming support; the hint does not change retry eligibility or reject a valid stream solely because of its content type.

The general `reliableRequest` wrapper never retries `POST`, `PUT`, `PATCH`, or `DELETE`. Repeating one could create a duplicate operation or charge twice. If your API has an idempotency key contract, put a separate, explicit retry policy around that operation.

An unsuccessful final response throws `HttpError` with `status`, `response`, and `attempts`. For both APIs, an untouched, unlocked error response body is automatically cancelled after `errorBodyTimeoutMs` (default 5,000 ms; integer 0 through 2,147,483,647). This cleanup window starts when the error is created, is separate from the request deadline, and does not keep a Node.js process alive. Status and headers remain accessible.

Read the error body promptly or call `await error.discardBody()` when it is not needed. Once a caller starts reading, locks the stream, or clones the response, the caller is responsible for finishing or cancelling the readers and cloned bodies. Automatic cancellation is best-effort, and is skipped for a used or locked body. Explicit discard rejects if the body is locked; cancel or release the reader first. Set `errorBodyTimeoutMs: 0` to retain the previous unlimited error-body ownership behavior; in this mode always consume or cancel the body yourself. Manually constructing `HttpError(response, attempts)` does not schedule automatic cancellation unless a third timeout argument is supplied. Retryable intermediate HTTP response bodies are discarded immediately, and successful responses are not affected.

```js
try {
  await reliableRequest(url);
} catch (error) {
  if (error instanceof HttpError) {
    console.error(error.status);
    await error.discardBody();
  }
  throw error;
}
```
Transport errors retain their original error. Errors thrown by `consume` propagate and are not retried, because the body or a stream may already have been partly read.

Pass ordinary `fetch` options such as `headers`, `credentials`, and `method` alongside the options above. The first argument must be a URL string or `URL`; `Request` objects are not supported because their bodies may be one-shot. With the default fetch, URL parsing and embedded credentials are checked before any transport attempt; browser and worker relative URLs resolve against the document base or worker location. In Node without a browser base, supply an absolute URL. A custom fetchImpl may implement its own URL resolution (including a configured Node origin); the library leaves that validation to the custom transport. Other invalid fetch options may still be indistinguishable from network errors. `fetchImpl` is available for tests or a compatible custom implementation.

## Run tests

```sh
npm test
```

The automated tests use Node's built-in test runner and require no dependency installation or AI model.

## Tests over real HTTP

Run all automated tests with:

    npm test

The integration tests start an actual HTTP server on your computer (not a fake fetch). They test both Ollama NDJSON and OpenAI-compatible SSE, break connections after the first words, stall streams, send transient server errors, and verify cancellation, deadline enforcement, and safe retry boundaries. You do not need to install a model, GPU drivers, or extra dependencies.

## Test against an installed local model

First start your existing Ollama, LM Studio, or llama.cpp server. Then use the optional smoke test. It sends a short text prompt, prints the streamed answer, and reports whether the protocol completed.

For Ollama, first run ollama list to find your installed model. For example:

    MODEL_PROTOCOL=ollama MODEL_NAME=qwen2.5:7b npm run test:model

The model name is an example; use one you actually have installed. The default Ollama endpoint is http://127.0.0.1:11434. If it is not running, start it normally (for example with ollama serve).

For an OpenAI-compatible endpoint in LM Studio or llama.cpp:

    MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:1234/v1 MODEL_NAME=your-installed-model npm run test:model

Replace the model and address with your server settings. For slow local models you can specify a larger deadline in milliseconds, for example MODEL_TIMEOUT_MS=300000.

On Windows PowerShell, an Ollama example is:

    $env:MODEL_PROTOCOL = 'ollama'
    $env:MODEL_NAME = 'qwen2.5:7b'
    npm run test:model

The smoke test does not retry a real model call automatically: it only checks that one generation succeeds. To test interrupted streams and automatic recovery without breaking your own model server, run npm test. Those tests simulate failures predictably and confirm that reset replaces the partial output. A restarted generation is not a continuation of the old text.

## Optional cross-protocol live stress check

With a running loopback inference server, use:

```bash
MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:8080/v1 MODEL_NAME=qwen2.5-0.5b npm run test:model:stress
```

For Ollama use `MODEL_PROTOCOL=ollama`, `MODEL_ENDPOINT=http://127.0.0.1:11434` and your installed model ID. LM Studio can use its OpenAI-compatible endpoint. The script runs three sequential long generations, two overlapping short client requests, five cancellations after the first visible delta, and a final short generation. Each cancellation checks for late events for 500 ms. Each request must produce text, make one fetch call and report no retries or resets; automatic retries are disabled. The script uses only 127.0.0.1 and never downloads models. Short long-stream samples are flagged rather than presented as long-answer evidence.

For slow models, set `STRESS_PROFILE=slow`. This defaults to two sequential samples and three cancellations (eight requests total), with shorter prompts and requested output caps of 160 tokens for sequential samples and 64 for other requests. The caps are applied by the diagnostic fetch adapter only, using OpenAI `max_tokens` or Ollama `options.num_predict`; they do not change the public streaming API. Servers may ignore these limits. A normal `length` finish reason is accepted and reported, not treated as an interrupted stream. The slow profile is a reduced workload, not equivalent to the default long-stream test. Failures report the stage and partial metrics.

Use `STRESS_ROUNDS=1` (range 1–5), `STRESS_CANCEL_ROUNDS=3` (range 1–10), or `MODEL_TIMEOUT_MS=300000` for different workloads. Two concurrent clients may be queued by the server; this is not evidence of parallel inference. CPU/GPU usage can increase. Ctrl+C cancels the active run. Node heap, RSS and external memory are sampled every 250 ms, with optional GC at stage boundaries via the npm command. Measurements include only the Node client process and are approximate, not proof of leak freedom or server-side cancellation. The tool does not retain generated answers.

## Optional long-stream Ollama stress check

After the normal live-model and recovery checks pass, you can sample repeated, longer responses with a real local Ollama model. **Git Bash**:

```bash
MODEL_NAME=qwen2.5:0.5b npm run test:ollama:stress
```

The test runs two regular generations by default, counts text chunks and characters without retaining the answer, and prints a few JavaScript heap snapshots. It does **not** deliberately interrupt the model. A 240-second total deadline is applied **per generation**, and `Ctrl+C` stops the script.

Set `STRESS_ROUNDS=1` for one run, or `MODEL_TIMEOUT_MS=300000` for a slower model. This uses only your local Ollama instance at `127.0.0.1`. CPU/GPU use will increase during generation. The sampled JavaScript heap **does not measure Ollama's own memory**, and passing the test does not prove that there are no memory leaks. If your model generates less than 500 characters, the script warns that the run was too short to be a strong long-answer stress sample.

## One-shot real Ollama connection-drop test

After the normal live-model test succeeds, you can check **recovery from an actual broken TCP stream** while Ollama stays running. This is an optional manual test and is not run automatically in CI because it requires a real installed model.

In **Git Bash** on Windows (or a macOS/Linux shell):

```bash
MODEL_NAME=qwen2.5:0.5b npm run test:ollama:recovery
```

Choose a model from `ollama list`. The default is `qwen2.5:0.5b`. For a different local Ollama port, set `OLLAMA_ENDPOINT=http://127.0.0.1:YOUR_PORT`. To allow a slow model more time, set `MODEL_TIMEOUT_MS=300000`.

In **Windows PowerShell**:

```powershell
$env:MODEL_NAME = 'qwen2.5:0.5b'
npm run test:ollama:recovery
```

The script checks that the model is installed, then starts a **temporary, random-port proxy bound only to 127.0.0.1**. It allows only two authenticated, text-only Ollama chat requests. On the first, it forwards the first real generated text event and deliberately drops the TCP connection. `streamLocalChat` should retry, emit `reset` to discard the partial answer, and complete a second fresh generation. The proxy does not stop Ollama, change your network settings, or send prompts to an outside server. It closes automatically at the end.

Expected success:

```text
Generation attempt 1
First connection interrupted: retrying safely
RESET: discarded partial text before the new answer
Generation attempt 2
Second generation completed

PASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset.
```

**Limits:** this generates twice, using extra local compute. It does **not** resume the interrupted generation or guarantee identical text. Do not use the fault proxy with remote or billable inference endpoints. The automatic CI test uses a fake local Ollama upstream with real TCP sockets, while this manual command checks against your actual installed model.

## Completion and recovery details

See the [stream contract](STREAM_CONTRACT.md) for completion markers, retry decisions, event ordering, and the optional `npm run test:model:recovery` command for Ollama or OpenAI-compatible servers. The recovery tools run from a source checkout, not the installed npm archive.

## Why another wrapper?

[Ky](https://github.com/sindresorhus/ky) is a more complete fetch client and already has a `totalTimeout` option. [p-retry](https://github.com/sindresorhus/p-retry) retries arbitrary async work with a time budget and cancellation. [Got](https://github.com/sindresorhus/got) is a capable Node.js HTTP client. Use one of them when you need its broader features. This project focuses on local text-model streams that can restart after partial output with an explicit reset event. The general fetch wrapper remains available for ordinary HTTP calls.

The design was informed by a timeout fix in [helper-with-conspects](https://github.com/Stairrax/helper-with-conspects). This implementation is written independently; no source code was copied from that GPL-3.0-only project.

## Project status and contributing

The npm package is published under MIT. The API is still early; review the [changelog](../CHANGELOG.md) when upgrading.

- [CONTRIBUTING.md](https://github.com/Stairrax/reliable-requests/blob/main/CONTRIBUTING.md) — how to run tests and propose changes
- [ROADMAP.md](https://github.com/Stairrax/reliable-requests/blob/main/ROADMAP.md) — current progress and planned improvements
- [GitHub Issues](https://github.com/Stairrax/reliable-requests/issues) — bug reports and features; remove access tokens and private prompts
- [SECURITY.md](https://github.com/Stairrax/reliable-requests/blob/main/SECURITY.md) — security disclosure guidance

Node 18 and 22 are tested in CI. Real installed models and different browsers still need hands-on verification; passing automation does not prove universal compatibility.

## License

Copyright (c) 2026 Stairrax.

This project uses the MIT License (SPDX: MIT). See the complete terms in [LICENSE](../LICENSE).

You may use, modify, and distribute the code, including in commercial and closed-source applications, provided you preserve the copyright and permission notices required by the license. The software is provided without warranty.
