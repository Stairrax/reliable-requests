# Live model recovery checks — 2026-12-02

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

## Scope

Together with the [earlier Ollama run](LIVE_TESTS_2026-11-29.md), these observations establish successful forced-disconnect recovery on the three tested local servers. They do not establish compatibility with every version or model, production reliability, live browser/CORS behavior beyond the observed Edge and Chrome configurations, or server-side cancellation of inference. These are single runs with different models and conditions, not comparative performance benchmarks. Live browser matrix, timeout and stress checks remain separate tasks.
