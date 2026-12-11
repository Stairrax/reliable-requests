# Stream completion and recovery contract

This document records the behavior of `streamLocalChat` and the upcoming async iterator. The protocol completion rules are shared.

## Completion

| Input | Result |
| --- | --- |
| OpenAI SSE: fully framed `data: [DONE]` event | Success |
| OpenAI SSE: `finish_reason` followed by EOF, without a complete DONE event | Interrupted stream |
| OpenAI SSE: partial DONE event or partial data event at EOF | Interrupted stream; incomplete event is discarded |
| Ollama NDJSON: valid event with `done: true`, including a final line without a newline | Success |
| Ollama NDJSON: `done_reason` without `done: true`, followed by EOF | Interrupted stream |
| Both: malformed event, unsupported tool output or protocol limit | Failure, no automatic retry |

A completion reason is metadata, not a substitute for the completion marker. A successful protocol completion can still represent truncated text (for example, reason `length`). No reason is fabricated when the server omits it. Each attempt starts with a fresh parser and completion state.

## Full-text convenience API (upcoming 0.4.0)

collectText delegates to streamLocalChat with an internal synchronous event handler. It resolves only on successful protocol completion, returns an empty string on valid empty completion, and replaces accumulated text after every reset. It does not expose completion metadata or partial text on failure. All terminal errors and arbitrary cancellation reasons propagate unchanged, and the same retry/deadline rules apply. This helper buffers the entire current generation; protocol line/event limits do not bound total answer length.

## Async iterator contract (upcoming 0.4.0)

`streamChat(options)` accepts the model-stream options except `onEvent`. It returns a single-use async iterator of the same discriminated event union. Construction performs no I/O and registers no caller abort listener; validation and the deadline start with the first `next()`. Concurrent pending `next()` calls are served in FIFO order.

All event types are delivered through one bounded handoff. The iterator holds at most one event awaiting a consumer; the synchronous parser can additionally accumulate the valid text events of one decoded 16 KiB slice. The current transport chunk, partially framed protocol line/event, transport buffers and caller-owned results are separate memory costs. An individual event can span slices and is subject to the existing protocol limits. A caller can also allocate memory by issuing arbitrarily many concurrent next requests. There is no unbounded library-side queue of generated events, but no guarantee about total process memory or instantaneous network-level backpressure.

The parser flushes already recognized valid text before propagating a subsequent protocol error in that slice, unless cancellation or a deadline prevents delivery. The consumer must clear its previous answer on reset, just as with the callback API. Completion metadata is available on the done event; it is not returned through a separate result promise.

In the iterator path the first nonempty parsed text switches the first-text clock to idle. The idle clock is suspended while a batch of events is being handed off, and resumes with its remaining budget. The overall timeout continues throughout delivery, including a stalled consumer. Neither phase timeout limits time spent waiting for the consumer. The callback path retains its existing synchronous delivery and phase-clock rules.

`break`, `return()` or an exception in a for-await loop closes the iterator and requests transport cancellation; `return()` waits for the producer to settle and pending next calls finish with done. `throw(reason)` closes it and rejects with the supplied value. Explicit close discards unread events and any as-yet-unobserved terminal error. It is an instruction to stop, not a way to inspect whether the generation succeeded. This text-event iterator has no separate return payload: `return()` resolves with `{ done: true, value: undefined }` and ignores extra JavaScript arguments. Without explicit close, caller abort and operation failure reject the oldest pending next call (or the next call made if none are pending) with the original reason, including falsy values. All remaining pending and future calls return done. Terminal settlement removes the caller abort listener even if the consumer never calls next again. A transport that ignores abort may continue its own work after the library settles, including a custom reader whose read or cancel promise never settles. The iterator abandons the blocked read on abort, requests cancellation and attempts to release the reader lock without waiting for arbitrary transport promises. The library cannot forcibly stop arbitrary custom code or guarantee that a nonconforming transport releases its own resources.

The total deadline is the fallback for an abandoned iterator (120,000 ms by default). A stalled consumer may retain an open connection and, in Node.js, referenced deadline timers can keep the process alive until the operation settles. Use an appropriate total timeout and explicitly close or abort unused iterators. Close manually if not using for-await. No reset or retry is started after cancellation wins. The synchronous callback API is not converted into an awaitable callback contract.

## Endpoint handling

The model endpoint is an HTTP(S) base URL. Query parameters are preserved when the protocol-specific chat path is appended. Fragments are rejected before transport, including an empty trailing #. URL credentials remain unsupported. Remote retry and redirect policies are unchanged.

## Generation parameters

Optional requestParams supports a limited protocol-specific set of native generation settings; see [Usage](USAGE.md). The payload is serialized once before the first attempt. Unknown top-level fields and overrides of model, messages, stream, n or unsupported output modes are rejected. Ollama uses native options; OpenAI-compatible settings are top-level. Neither protocol changes its completion or reset rules.

## Retry decisions

| Failure | Eligible for another attempt? |
| --- | --- |
| HTTP 429, 500, 502, 503, 504 | Yes |
| Other HTTP errors | No |
| Fetch or reader failure | Only if the transport predicate accepts it (default: TypeError) |
| EOF without completion, missing body, incomplete UTF-8 at EOF | Yes |
| Invalid UTF-8 detected while decoding, invalid JSON or event fields | No |
| Model-reported error, unsupported output, redirect, parser limit | No |
| Exception from an event callback or retry predicate | No |
| Cancellation, total deadline or optional stream phase timeout reached | No |

The retry predicate must return literal boolean true; other values do not grant permission. A JSON content type with an incomplete response and no text may add a non-streaming response hint, without changing retry eligibility. A valid completion is never rejected solely because of its MIME type.

Eligibility is not a guarantee of a retry. The remaining retry budget, total deadline, Retry-After delay and explicit remote-retry permission still apply. The transport predicate cannot override other safety rules. A fresh generation is not a continuation and can produce different text or incur another charge.

## Event ordering

With visible text followed by a recoverable failure, the normal sequence is:

`attempt(1) -> delta(1)* -> retry(1) -> reset(2) -> attempt(2) -> delta(2)* -> done(2)`

The reset is emitted after the retry delay, before the next attempt and before its first delta. If no text was emitted, reset is omitted. If cancelled during the delay, no reset or next attempt is emitted. If a callback throws, the exception is propagated without another request. A terminal failure does not automatically clear visible text; the application must choose how to mark or remove a failed answer. The UI must process reset synchronously before appending later deltas.

## HTTP error body ownership

A final HTTP error retains its response headers and a temporarily readable body. By default an untouched, unlocked error body is cancelled after 5,000 ms. Both APIs accept `errorBodyTimeoutMs` (0 disables automatic cleanup). Reading, locking or cloning transfers body cleanup responsibility to the caller. `HttpError.discardBody()` explicitly cancels the body and rejects if it is locked. Intermediate retry response bodies are discarded immediately. This separate cleanup window does not change successful stream completion, retry/reset ordering or operation deadlines.

## Timeout scope

The default streaming timeout is 120,000 ms; the general request wrapper defaults to 30,000 ms. Both cover their respective total operations, including retry delays (and response consumption when applicable). A synchronous callback cannot be preempted.

Optional `firstTextTimeoutMs` measures from each attempt's request start (including response headers) to the first nonempty text delta. Optional `idleTimeoutMs` starts after the first nonempty text delta and restarts at each subsequent nonempty text delta. It also covers waiting for the completion marker after the last text. Heartbeats, role metadata, empty deltas and incomplete protocol frames do not restart either clock. A valid completion without any text succeeds if received within the active deadlines.

Both options are disabled when omitted and otherwise require integer milliseconds from 1 to 2147483647. Phase clocks are per attempt and inactive during retry backoff. The total deadline always remains active. A phase timeout aborts the operation with `StreamTimeoutError` (`code: 'STREAM_TIMEOUT'`, `phase: 'first-text' | 'idle'`, `timeoutMs`); it is terminal and does not trigger a retry or reset. Already emitted text stays visible. Total timeout rejects with RequestTimeoutError using the operation timeout. A transport-supplied RequestTimeoutError retains its own identity and diagnostic when the library's deadline has not expired. Caller cancellation rejects with the exact caller signal.reason, including non-Error values; cancellation is terminal and does not trigger a retry or reset. With a default abort(), the platform's AbortError is preserved. These phase-specific options do not apply to `reliableRequest`.

## Optional live recovery check

The existing Ollama test remains available. The shared Node.js-only command exercises both Ollama and OpenAI-compatible servers through a temporary loopback HTTP proxy. It forwards the first valid text event and cuts the first TCP connection; the second request is passed through. The proxy accepts only authenticated requests from the test client, rejects browser origins, allows at most two requests, and only connects to an HTTP server at 127.0.0.1. The first text event is re-framed using its original protocol; the second response is forwarded unchanged. Do not use this test against remote or billable endpoints. Authentication to the upstream model server is not supported by this test.

PowerShell, LM Studio (set the exact loaded model identifier):

```powershell
$env:MODEL_PROTOCOL = 'openai'
$env:MODEL_ENDPOINT = 'http://127.0.0.1:1234/v1'
$env:MODEL_NAME = 'your-loaded-model-id'
npm run test:model:recovery
```

For Ollama, set MODEL_PROTOCOL to ollama and use the Ollama endpoint and model ID. For llama.cpp, use its actual listening port (for example 8080) and served model identifier. Increase `MODEL_TIMEOUT_MS` for slow inference if necessary. Expected result: two attempts, one TCP cut, one retry, one reset, a nonempty second answer and a valid completion marker.

## Live validation record template

| Server / build | Model ID | Node / OS | Checkout SHA | Normal | TCP recovery | Cancel | Timeout | CORS / browser |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LM Studio | | | | | | | | |
| llama.cpp | | | | | | | | |
| Ollama | | | | | | | | |

Record PASS, FAIL, or NOT RUN separately for each check; include observed event order and errors. The synthetic TCP test uses a mock upstream. It is not evidence that a real model server passed.
