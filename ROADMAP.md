# Roadmap

The focus is **predictable recovery for text-only local model streams**, not faster GPU inference or an all-purpose HTTP framework.

## Included in main

- [x] Dependency-free fetch wrapper with a shared timeout and conservative retries
- [x] Ollama NDJSON and OpenAI-compatible SSE text streams
- [x] Interrupted-stream restart with explicit `reset` event
- [x] Cancellation and clear error classes
- [x] Node 18/22/24 unit and localhost HTTP fault-injection tests
- [x] Browser demo with simulated failures
- [x] Shared TCP fault injector and CLI for both protocols, verified against fake servers
- [x] Document completion and retry/reset event ordering and test the stream contract
- [x] Optional no-telemetry stream metrics
- [x] Optional first-text and idle timeouts with terminal phase errors
- [x] MIT license and contributor guidance

## Live validation and remaining work

- [x] Verify Ollama with Qwen 2.5 0.5B using the smoke test and forced-disconnect command (Windows; other models and platforms remain to be checked)
- [x] Verify a normal streamed response with llama.cpp build 12212 and Qwen 2.5 0.5B on Windows
- [x] Verify live LM Studio text streaming in Node.js and browser Stop followed by a completed request ([2026-11-29 run record](docs/LIVE_TESTS_2026-11-29.md); server/browser versions and checkout SHA were not captured)
- [x] Verify interrupted stream recovery with llama.cpp and LM Studio on Windows ([2026-12-02 run record](docs/LIVE_TESTS_2026-12-02.md))
- [x] Verify live llama.cpp streaming, client Stop and a new request on Windows in Edge, Chrome, Playwright Firefox 142.0.1 and WebKit 26.0 ([2026-12-02 run record](docs/LIVE_TESTS_2026-12-02.md))
- [ ] Extend live checks to Safari on macOS/iOS and other server/platform combinations
- [x] Observe successful cross-origin llama.cpp streaming in the four tested Windows browser configurations
- [x] Capture CORS preflight headers for all three tested local servers, including LM Studio before and after enabling CORS
- [x] Bound unfinished protocol lines and verify limits with stress tests
- [x] Verify first-text and idle timeout error paths on the three tested local servers
- [x] Verify bounded sequential, overlapping-client and cancellation stress scenarios on Ollama and llama.cpp and a reduced workload on LM Studio
- [ ] Verify full-size LM Studio workload within a suitable deadline; the first default-profile run timed out
- [ ] Exercise extreme payload sizes and very long generations
- [ ] Check large answers and slower CPU inference
- [ ] Get feedback from outside developers
- [ ] Review package metadata and third-party license handling
- [x] Get explicit maintainer approval for the v0.2.0 npm publication

## v0.2.0 package release

- [x] Separate public package entry without reorganizing runtime modules
- [x] TypeScript declarations and valid/invalid consumer checks
- [x] Explicit package contents, ESM exports, and repository metadata
- [x] Install and exercise the actual npm archive in CI
- [x] Keep v0.1.0 under GPL-3.0-only; current source is MIT
- [x] Review the release PR and publish v0.2.0 to npm

## Next minor release and 1.0 criteria

- [x] Priority technical audit fixes (RR-01 through RR-07, RR-P3 and RR-P5)
- [x] Full-text convenience API and package-consumer checks
- [x] AsyncIterable implementation, regression/package/browser CI, independent review and audit fixes merged in PR #32
- [x] Weekly/manual real Ollama CI and iterator verification harness; scheduled live run recorded on December 14
- [x] Live iterator and collectText verification on LM Studio and standalone llama.cpp on Windows; [December 18 validation record](docs/LIVE_TESTS_2026-12-18.md)
- [x] Pre-release regression, package and synthetic/loopback recovery validation on PR #33 main
- [ ] Prepare README demonstration and finalize release metadata; rerun CI on the exact candidate before publishing 0.4.0
- [x] Frontend, CORS and migration recipes
- [x] Synthetic one-million-event, 150-parallel and 10,000 cancellation checks in CI
- [ ] Extended live-model/network resource checks
- [ ] Live verification of generation parameters and expanded platform/model coverage
- [ ] Independent adopter feedback and final public API review

1.0 requires documented stable contracts, no known critical/high defects in supported scenarios, passing regression/package/browser checks, recorded resource and live-model validation, and an external integration trial. Release criteria are targets, not a guarantee or promised date.

## Possible next improvements

- User-selectable retry policy and per-attempt diagnostics
- Optional configurable backpressure tuning beyond the fixed iterator handoff
- Fault-injection helpers developers can use in their apps
- Concurrency controls and queue diagnostics

**Out of scope:** executing model tools, promising identical output after restart, secretly replaying billable remote requests, or guaranteeing exactly-once generation.
