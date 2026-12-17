# Changelog

## 0.4.0 — prepared 2026-12-18

- Harden iterator cancellation and deadlines against nonconforming custom readers that never settle read or cancel. Clarify phase-timeout scope and explicit close semantics after independent review.

- Add streamChat, a lazy single-use async event iterator with bounded library-side handoff, FIFO next requests, exact abort reasons and explicit return/throw cleanup. Preserve the synchronous callback contract and shared recovery logic.
- Pause iterator idle clocks during batch delivery while retaining the total deadline; add regression, HTTP, package, browser and resource diagnostics.

- Add collectText, a Promise<string> convenience API that uses the same stream recovery, discards partial generations on reset and preserves exact terminal errors and cancellation reasons.
- Document the 0.x versioning policy, historical compatibility evidence and focused local-stream use cases.
- Add weekly/manual live Ollama verification, a cross-protocol iterator verification command, React/CORS/migration recipes, and record successful pre-release real-model checks on Ollama, LM Studio and llama.cpp ([December 18 validation record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-18.md)).

### Migration from 0.3.1

- Error responses: read the body promptly, call HttpError.discardBody(), or set errorBodyTimeoutMs: 0 if you need the previous caller-owned lifetime.
- Cancellation: custom AbortSignal.reason values now propagate exactly; use the caller signal rather than assuming every cancellation is an AbortError.
- Model endpoints: query parameters are now preserved and URL fragments rejected. Remove fragments from configured endpoints.
- Default Fetch validates URL syntax and embedded credentials before retry classification. Custom transports retain their own resolution rules.

### Other changes

- Add optional protocol-specific generation parameters (OpenAI-compatible sampling and output limits; Ollama options and keep_alive), protecting required stream fields and reusing a single serialized payload across retries.
- Validate default-fetch URLs before retrying while retaining browser relative URLs and custom transport URL resolution.
- Preserve custom transport timeout diagnostics; document strict boolean retry predicates and improve incomplete JSON response diagnostics without changing retry or completion rules.
- Preserve the exact caller cancellation reason in both APIs, including non-Error values. Default cancellation still uses AbortError; custom cancellation reasons change the public error contract.
- Preserve model endpoint query parameters and reject URL fragments instead of silently removing them.
- Update the security policy for published 0.x releases and include it in the npm archive.
- Bound the lifetime of untouched terminal HTTP error bodies in both APIs to 5 seconds by default; add configurable `errorBodyTimeoutMs` (0 restores caller-managed ownership) and `HttpError.discardBody()`. This changes the error-body lifetime contract; callers who defer reading must explicitly opt out.
- Discard intermediate HTTP error bodies immediately and add socket-level regression tests.

## 0.3.1 — prepared 2026-12-02

- Harden retry-delay cancellation and listener cleanup.
- Preserve terminal stream errors from custom transports without consulting the retry predicate.
- Add cancellation, late response cleanup, ordinary network retry and normalized loopback regression tests.
- Add npm discovery keywords.

## 0.3.0 — prepared 2026-12-02

- Add optional first-text and text-idle deadlines for model streams with a distinct public `StreamTimeoutError`, leaving existing timeout and retry behavior unchanged when omitted.
- Include TypeScript declarations and package consumer checks for the new timeout options and error.
- Add optional live browser verification with Stop, late-event checks and a subsequent completed generation.
- Add bounded cross-protocol model stress diagnostics, including a reduced profile for slower models, overlapping clients, repeated cancellations and client memory observations.
- Record manual Windows recovery, phase-timeout and CORS preflight observations on Ollama, LM Studio and llama.cpp. Default stress runs passed on Ollama and llama.cpp; LM Studio passed the reduced workload after a default-profile timeout.
- Add release-only npm trusted publishing validation and archive verification, with no publishing on pull requests.
- Run core CI on test and documentation branches.

## 0.2.1 — prepared 2026-12-02

- Unify the local recovery test proxy and CLI across Ollama and OpenAI-compatible servers; preserve the original Ollama command.
- Document and test completion markers, retry/reset ordering, cancellation, callback failures and fresh attempt metadata.
- Verify one-choice requests and real TCP fault recovery against fake upstream servers. Live LM Studio and llama.cpp recovery is still pending.

- Keep fault-proxy requests text-only by forwarding only role and content fields.
- Include the model compatibility and stream contract guides in the npm archive and verify packaged documentation links.
- Verify archive, installed package and lockfile versions against the source manifest instead of hard-coding the previous release number.

## 0.2.0 — 2026-11-30

- Add the public `reliable-requests` entry for HTTP requests, local model streams, metrics, and public error classes. Internal module paths are not package exports.
- Include TypeScript declarations with inferred `consume` results and discriminated stream events. Runtime code remains JavaScript with no runtime dependencies.
- Define the ESM package contents and verify an installed npm archive in a clean consumer project, including NodeNext and Bundler type resolution.
- Use MIT for the current source and published package. The existing v0.1.0 tag and release retain GPL-3.0-only.
- Preserve the existing request, retry, reset, and cancellation behavior.

## 0.1.0

Initial GitHub release: HTTP request deadlines and retries, Ollama/OpenAI-compatible streams, reset events, metrics, and the browser demo. Released under GPL-3.0-only; not published to npm.
