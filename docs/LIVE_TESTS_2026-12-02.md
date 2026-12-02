# Live model recovery, browser and timeout checks — 2026-12-02

Manual Windows runs reported by the maintainer from Git Bash terminal output. These are real local inference servers, not the mock servers used by CI. The recovery command introduces a TCP interruption in a temporary loopback proxy without stopping the model server.

## Environment

| Item | LM Studio | llama.cpp |
| --- | --- | --- |
| Package version | 0.2.1 | 0.2.1 |
| Server version | App version not captured; CLI commit `43d4b26` | 0.9.0-dev, build 12212, commit `d78f4255d`; Windows x86_64 |
| Model ID | `qwen2.5-7b-instruct-uncensored` | `qwen2.5-0.5b` (server alias) |
| Model details | Qwen 2.5 7B; exact quantization not captured at run time | Qwen 2.5 0.5B Instruct GGUF, Q4_K_M |
| Endpoint | `http://127.0.0.1:1234/v1` | `http://127.0.0.1:8080/v1` |
| Node.js | Not separately captured at run time | v24.22.1 |
| Checkout SHA | Not separately captured at run time | `bfb1a6451ec84980c829e0017642efb0dd055211` |

## Observed results

| Server | Attempts | TCP cuts | Retries | Resets | Elapsed | Final visible characters | Finish reason | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| LM Studio | 2 | 1 | 1 | 1 | 15473 ms | 177 | stop | PASS |
| llama.cpp | 2 | 1 | 1 | 1 | 1785 ms | 284 | stop | PASS |

Both terminal logs reported the following sequence:

```text
Generation attempt 1
First connection interrupted: retrying safely
RESET: discarded partial text before the new answer
Generation attempt 2
Second generation completed
PASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset.
```

The final answer was nonempty, and both runs reported that no text from the interrupted attempt was appended to the final answer. The shared runner checks exact attempt/reset/delta ordering and successful completion.

## Reproduction commands

Run from a repository checkout with dependencies installed and the relevant model server running. Use the actual model ID served by the local server.

```bash
MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:1234/v1 MODEL_NAME=qwen2.5-7b-instruct-uncensored MODEL_TIMEOUT_MS=300000 npm run test:model:recovery
```

```bash
MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:8080/v1 MODEL_NAME=qwen2.5-0.5b MODEL_TIMEOUT_MS=300000 npm run test:model:recovery
```

## Live browser check — Microsoft Edge

The maintainer used Microsoft Edge on Windows (exact browser version not recorded), with the demo at `http://127.0.0.1:4173` and llama.cpp at `http://127.0.0.1:8080/v1`. The demo used the OpenAI-compatible protocol and model alias `qwen2.5-0.5b`. Results were transcribed from screenshots, not automated browser runs.

| Scenario | Client status | Attempts | Retries | Resets | Visible characters | First text | Elapsed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Stop during generation | Stopped / Cancelled by user | 1 | 0 | 0 | 637 | 135 ms | 3891 ms |
| New request after Stop | Completed / Response completed | 1 | 0 | 0 | 34 | 120 ms | 402 ms |

The first two unsuccessful connection attempts used the wrong protocol or port. With the corrected configuration, cross-origin streaming worked, client cancellation was observed, and a subsequent request completed normally. No independent CORS preflight header capture or server-side cancellation measurement was provided. The second answer did not follow its one-word instruction; model answer quality is outside the transport test.

## Live browser check — Google Chrome

The maintainer repeated the llama.cpp browser cancellation and next-request scenarios in Google Chrome on Windows. The exact browser version was not captured. Results are from the supplied demo output.

| Scenario | Client status | Attempts | Retries | Resets | Visible characters | First text | Elapsed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Stop during generation | Stopped / Cancelled by user | 1 | 0 | 0 | 373 | 183 ms | 2464 ms |
| New request after Stop | Completed / Response completed | 1 | 0 | 0 | 63 | 124 ms | 647 ms |

Cross-origin streaming and client cancellation worked in this reported configuration. The short response was longer than requested, which is not a transport failure. Server-side cancellation and independent CORS header capture were not measured.

## Automated live browser checks — Playwright

The maintainer ran the new opt-in browser test against the same llama.cpp model and endpoint on Windows, with Node.js v24.22.1 and checkout `03068fd57ffd2f3845f7f0c31e3597f8426d294d` (PR #20). Each engine used a temporary loopback demo origin and actual HTTP requests to the model server, without response interception.

| Engine | Scenario | Attempts | Retries | Resets | Visible characters | First text | Elapsed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Firefox 142.0.1 | Stop after visible text | 1 | 0 | 0 | 4 | 323 ms | 324 ms |
| Firefox 142.0.1 | New request after Stop | 1 | 0 | 0 | 57 | 156 ms | 879 ms |
| WebKit 26.0 | Stop after visible text | 1 | 0 | 0 | 4 | 188 ms | 191 ms |
| WebKit 26.0 | New request after Stop | 1 | 0 | 0 | 34 | 142 ms | 427 ms |

Both engines reported PASS for live cross-origin streaming, client cancellation, unchanged visible output for 500 ms after Stop, and completion of a fresh request. The script also checked one POST per generation and no page errors. The test is opt-in and does not download model weights.

Reproduce with a running llama.cpp server and the optional Playwright installation:

```bash
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install firefox webkit
BROWSER_ENGINE=firefox MODEL_NAME=qwen2.5-0.5b npm run test:browser:live
BROWSER_ENGINE=webkit MODEL_NAME=qwen2.5-0.5b npm run test:browser:live
```

Playwright WebKit on Windows is not a test of Safari on macOS or iOS. The 500 ms observation is bounded and does not establish that the inference server stopped computing. No independent CORS preflight headers were captured.

## Live stream phase timeouts — llama.cpp

After merging PR #21, the maintainer fast-forwarded the local main checkout to `6cfa0f7472df746309bcbfa6c7f39a912b796334`. The local `npm run check` reported 109 passing tests, zero failures, and successful installed-package and TypeScript checks (nine invalid-use checks each for NodeNext and Bundler). The package still declares version 0.2.1; the timeout options are unreleased on npm.

The maintainer then exercised the running llama.cpp endpoint at `http://127.0.0.1:8080/v1` with model alias `qwen2.5-0.5b`, a total deadline of 120000 ms, and two configured retries. All three scenarios reported PASS.

| Scenario | First-text limit | Idle limit | First text | Elapsed | Deltas | Visible characters | Completed | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Normal | 15000 ms | 5000 ms | 174 ms | 22588 ms | 724 | 3370 | Yes | None |
| First text | 10 ms | 5000 ms | — | 20 ms | 0 | 0 | No | STREAM_TIMEOUT / first-text |
| Idle | 15000 ms | 1 ms | 153 ms | 170 ms | 1 | 4 | No | STREAM_TIMEOUT / idle |

Each scenario reported one attempt, zero retries and zero resets. The idle timeout retained four visible characters. The measurements use the library metrics rather than independent network timestamps; the intentionally tiny phase limits demonstrate the error paths, not realistic production settings or precise timer accuracy. The server was not deliberately stalled. This is a single set of manual runs, not a latency benchmark or proof of server-side cancellation. LM Studio was subsequently checked with a shorter prompt and relaxed normal limits; see below.

## Live model stress diagnostics — llama.cpp

The maintainer ran `MODEL_NAME=qwen2.5-0.5b npm run test:model:stress` on Windows with Node v24.22.1 and checkout `8b87d7ad3e7dab465cebcb3ab6d22a26d2e0a32d` (PR #22). The same llama.cpp endpoint was used with a 240000 ms deadline per request and retries disabled. The run reported six completions, five cancellations, eleven POST attempts, two overlapping clients, 11918 received characters and 2372 deltas. Every completed request reported finish reason `stop`.

| Scenario | Visible characters | Deltas | First text (ms) | Elapsed (ms) |
| --- | ---: | ---: | ---: | ---: |
| Long 1 | 2924 | 589 | 325 | 19274 |
| Long 2 | 4438 | 956 | 60 | 29701 |
| Long 3 | 3078 | 573 | 41 | 17164 |
| Parallel 1 | 510 | 84 | 298 | 3559 |
| Parallel 2 | 468 | 79 | 298 | 3410 |
| Cancellation 1 | 1 | 1 | 274 | 277 |
| Cancellation 2 | 1 | 1 | 33 | 34 |
| Cancellation 3 | 1 | 1 | 31 | 32 |
| Cancellation 4 | 1 | 1 | 31 | 32 |
| Cancellation 5 | 1 | 1 | 32 | 33 |
| Final | 495 | 86 | 144 | 2546 |

Each cancellation retained the first delta, reported no additional events within its 500 ms observation window, and was followed by a successful final generation. No retries or resets were reported.

Memory diagnostics for the Node client process (MiB, GC requested at stage boundaries):

| Stage | Heap | RSS | External |
| --- | ---: | ---: | ---: |
| Baseline | 4.77 | 45.60 | 2.08 |
| After sequential | 8.94 | 58.38 | 4.22 |
| After parallel | 8.84 | 58.44 | 4.18 |
| After cancellations | 9.34 | 58.82 | 4.21 |
| After final | 9.36 | 59.04 | 4.21 |

The runner reported 310 samples, sampled peak heap 10.25 MiB, sampled peak RSS 58.99 MiB and sampled peak external memory 4.26 MiB. The final RSS checkpoint (59.04 MiB) exceeds the reported sampled peak because sampling precedes GC at checkpoints. These are separate observations rather than a process-wide maximum. This single bounded workload does not establish leak freedom, parallel server-side inference, or server-side cancellation. LM Studio was subsequently tested with a reduced workload; see below.

## Live model stress diagnostics — Ollama

The maintainer ran the same stress CLI with protocol `ollama`, endpoint `http://127.0.0.1:11434/`, model `qwen2.5:0.5b`, Node v24.22.1 on Windows and checkout `8b87d7ad3e7dab465cebcb3ab6d22a26d2e0a32d`. The per-request deadline was 240000 ms and retries were disabled. Ollama's exact server version was not captured in this log.

| Scenario | Visible characters | Deltas | First text (ms) | Elapsed (ms) |
| --- | ---: | ---: | ---: | ---: |
| Long 1 | 2909 | 553 | 3192 | 19269 |
| Long 2 | 5101 | 1107 | 67 | 41794 |
| Long 3 | 4236 | 864 | 78 | 30484 |
| Parallel 1 | 502 | 95 | 233 | 3013 |
| Parallel 2 | 633 | 119 | 3050 | 6470 |
| Cancellation 1 | 9 | 1 | 266 | 268 |
| Cancellation 2 | 1 | 1 | 51 | 53 |
| Cancellation 3 | 1 | 1 | 58 | 58 |
| Cancellation 4 | 1 | 1 | 45 | 46 |
| Cancellation 5 | 1 | 1 | 45 | 46 |
| Final | 502 | 87 | 182 | 2634 |

The run reported six completions (all finish reason stop), five cancellations, eleven POST attempts, two overlapping clients, 13896 received characters and 2830 deltas. All requests reported one attempt and zero retries or resets. The five 500 ms late-event checks and final generation passed.

| Stage | Heap (MiB) | RSS (MiB) | External (MiB) |
| --- | ---: | ---: | ---: |
| Baseline | 4.77 | 45.57 | 2.08 |
| After sequential | 8.63 | 57.45 | 4.20 |
| After parallel | 8.85 | 57.68 | 4.19 |
| After cancellations | 9.27 | 58.30 | 4.21 |
| After final | 9.28 | 58.31 | 4.23 |

419 memory samples; sampled peak heap 10.16 MiB, RSS 58.30 MiB, external 4.23 MiB. Checkpoints were measured after requested GC, whereas sampled peaks exclude some post-GC measurements. This is a bounded client-process observation, not evidence of leak freedom, parallel server inference, or a controlled performance benchmark. The longer initial text latency may reflect model loading, but this was not independently measured.

## Live stream phase timeouts — Ollama

The maintainer repeated the three phase-timeout scenarios using protocol `ollama`, endpoint `http://127.0.0.1:11434`, and model `qwen2.5:0.5b`. The total deadline was 120000 ms, with two configured retries.

| Scenario | First-text limit | Idle limit | First text | Elapsed | Deltas | Visible characters | Completed | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Normal | 15000 ms | 5000 ms | 173 ms | 15094 ms | 489 | 2378 | Yes | None |
| First text | 10 ms | 5000 ms | — | 27 ms | 0 | 0 | No | STREAM_TIMEOUT / first-text |
| Idle | 15000 ms | 1 ms | 70 ms | 78 ms | 1 | 4 | No | STREAM_TIMEOUT / idle |

All three reported PASS with one attempt, zero retries and zero resets. The idle timeout retained four visible characters. These are client-side measurements using intentionally small phase limits, not a deliberately stalled server or evidence of precise timer accuracy.

## Live model stress diagnostics — LM Studio (reduced workload)

The original default-profile attempt at checkout `8b87d7ad3e7dab465cebcb3ab6d22a26d2e0a32d` failed before the first completed scenario with REQUEST_TIMEOUT at the configured 300000 ms total deadline. A separate non-streaming request limited to 100 completion tokens completed in 33.262 seconds with finish reason length (approximately 3.0 completion tokens per second including request overhead). This suggests the original workload may exceed the deadline, but does not independently establish its cause.

The maintainer reran with `STRESS_PROFILE=slow` at checkout `d3fff6cbef3d206881ab811089fe0dbbcabc4cd8`, Node v24.22.1 on Windows, model `qwen2.5-7b-instruct-uncensored`, protocol openai and endpoint `http://127.0.0.1:1234/v1`. The reduced profile used two sequential generations, two overlapping clients, three cancellations and a final generation, requested output caps of 160/64 tokens, 300000 ms per-request deadline and no retries.

| Scenario | Visible characters | Deltas | First text (ms) | Elapsed (ms) | Outcome |
| --- | ---: | ---: | ---: | ---: | --- |
| Long 1 | 282 | 53 | 3078 | 18123 | stop |
| Long 2 | 285 | 58 | 1220 | 19247 | stop |
| Parallel 1 | 441 | 64 | 5383 | 31933 | length |
| Parallel 2 | 249 | 40 | 5349 | 25674 | stop |
| Cancellation 1 | 1 | 1 | 479 | 603 | cancelled |
| Cancellation 2 | 1 | 1 | 824 | 825 | cancelled |
| Cancellation 3 | 1 | 1 | 311 | 312 | cancelled |
| Final | 341 | 54 | 491 | 15245 | stop |

The reduced run reported PASS: five completed streams, three cancellations, eight POST attempts, two overlapping clients, 1601 received characters and 272 deltas. All requests reported one attempt, zero retries and zero resets. The length finish reason was accepted as a completed transport stream, not a fully answered prompt. All three cancellation observation windows of 500 ms passed.

| Stage | Heap (MiB) | RSS (MiB) | External (MiB) |
| --- | ---: | ---: | ---: |
| Baseline | 4.77 | 43.77 | 2.08 |
| After sequential | 8.63 | 54.89 | 4.20 |
| After parallel | 8.50 | 55.39 | 4.20 |
| After cancellations | 8.73 | 55.70 | 4.21 |
| After final | 8.78 | 55.92 | 4.24 |

357 samples; sampled/checkpoint peak heap 9.99 MiB, RSS 55.92 MiB, external 4.24 MiB. Both sequential samples were flagged as shorter than 1000 visible characters. This confirms bounded reduced-workload behavior, not full default-profile success or long-answer stability. Memory measurements cover the Node client process only and are not evidence of leak freedom or parallel server inference.

## Live stream phase timeouts — LM Studio

The maintainer repeated the three phase-timeout scenarios using protocol `openai`, endpoint `http://127.0.0.1:1234/v1`, model `qwen2.5-7b-instruct-uncensored` and the shorter prompt "Explain HTTP in three short sentences." The total deadline was 120000 ms, with two configured retries.

| Scenario | First-text limit | Idle limit | First text | Elapsed | Deltas | Visible characters | Completed | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Normal | 30000 ms | 10000 ms | 1901 ms | 11615 ms | 41 | 238 | Yes | None |
| First text | 10 ms | 10000 ms | — | 26 ms | 0 | 0 | No | STREAM_TIMEOUT / first-text |
| Idle | 30000 ms | 1 ms | 527 ms | 536 ms | 1 | 4 | No | STREAM_TIMEOUT / idle |

All three reported PASS with one attempt, zero retries and zero resets. The idle timeout retained four visible characters. This completes the three-scenario live phase-timeout check on all three tested servers, using intentionally tight limits and a shorter prompt for the slower model. These measurements do not independently establish server-side cancellation or timer accuracy.

## CORS preflight — LM Studio

The maintainer sent an OPTIONS request to `http://127.0.0.1:1234/v1/chat/completions` with origin `http://127.0.0.1:4173`, requested method POST and requested header content-type.

| Configuration | HTTP status | Allow-Origin | Allow-Headers | Allow-Methods |
| --- | --- | --- | --- | --- |
| Before enabling CORS | 400 | Absent | Absent | Absent |
| After restarting with CORS enabled | 200 | * | * | PUT, POST, PATCH, DELETE, GET |

The initial response body was `{"error":"'messages' field is required"}`; the successful preflight returned `{}`. This establishes successful preflight response headers for this configuration, not a new browser streaming test. Wildcard permissions are broad; keep the server bound to loopback and disable unnecessary CORS access after testing. No inference request was sent by these OPTIONS commands.

## CORS preflight — Ollama

An OPTIONS request to `http://127.0.0.1:11434/api/chat` with origin `http://127.0.0.1:4173`, requested method POST and requested header content-type returned HTTP 204 No Content.

- Access-Control-Allow-Origin: http://127.0.0.1:4173
- Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS
- Access-Control-Allow-Headers: includes Content-Type and Authorization
- Access-Control-Max-Age: 43200 seconds
- Allow: POST
- Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers

The response permits the tested origin, method and header. It does not establish that other origins are denied or that an actual browser POST completes. No additional generation was performed in this check.

## CORS preflight — llama.cpp

An OPTIONS request to `http://127.0.0.1:8080/v1/chat/completions` with origin `http://127.0.0.1:4173`, requested method POST and requested header content-type returned HTTP 200 OK, Server: llama.cpp, and an empty response body.

- Access-Control-Allow-Origin: http://127.0.0.1:4173
- Access-Control-Allow-Credentials: true
- Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS
- Access-Control-Allow-Headers: *

These headers permit the tested non-credentialed JSON preflight. Credentialed requests have additional requirements; the observed origin does not establish that other origins are denied. Separate earlier live browser checks on llama.cpp succeeded. This completes the planned preflight header capture on the three tested configurations, without establishing universal CORS behavior.

## Scope

Together with the [earlier Ollama run](LIVE_TESTS_2026-11-29.md), these observations establish successful forced-disconnect recovery on the three tested local servers. They do not establish compatibility with every version or model, production reliability, live browser/CORS behavior beyond the observed Edge, Chrome, Firefox and WebKit configurations, or server-side cancellation of inference. These are single runs with different models and conditions, not comparative performance benchmarks. Wider browser/platform coverage, other CORS configurations, and further stress checks remain separate tasks.
