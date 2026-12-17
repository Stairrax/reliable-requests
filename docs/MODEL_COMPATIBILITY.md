# Model compatibility and recovery checks

Compatibility depends on the server's streaming protocol, not the model family. The library sends text chat messages and reads text deltas from Ollama NDJSON or OpenAI-compatible Chat Completions SSE. A different model name does not require a separate adapter when the server keeps that contract.

## Evidence so far

| Server | Protocol | Recorded live model | Normal response | Forced-disconnect recovery |
| --- | --- | --- | --- | --- |
| Ollama | `ollama` | `qwen2.5:0.5b` | Passed on Windows | Passed on Windows |
| LM Studio | `openai` | `qwen2.5-7b-instruct-uncensored` | Passed in Node and browser on Windows | Passed on Windows (2026-12-02) |
| llama.cpp | `openai` | Qwen 2.5 0.5B | Passed on Windows, build 12212 | Passed on Windows (2026-12-02) |

These are limited observations, not certification of every server version or model. See [the recorded live checks](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-11-29.md), [the December 2 recovery results](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-02.md) and [the roadmap](https://github.com/Stairrax/reliable-requests/blob/main/ROADMAP.md). Automated fake-server checks verify both protocols and the recovery command without loading a model.

## Pre-release iterator evidence (December 18, 2026)

| Server | Environment | Iterator verification |
| --- | --- | --- |
| Ollama 0.40.16 | Linux x64, Node 22.23.5, Qwen2.5 0.5B | Six scenarios plus callback smoke passed |
| LM Studio | Windows x64, Node 24.22.1, Qwen2.5 7B | Six scenarios passed |
| llama.cpp (standalone) | Windows x64, Node 24.22.1, Qwen2.5 7B Q3_K_S | Six scenarios passed |

All three runs used main commit `6ad8516` and included early break, caller cancellation, a fresh request and forced interruption/recovery. The Windows server versions were not recorded. The [December 18 validation record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-18.md) includes scenario timings, exact scope and outstanding coverage. These are checkout results for upcoming 0.4.0, not tests of the published 0.3.1 package.

## Additional Windows observations

| Server | First-text and idle deadlines | Bounded stress workload |
| --- | --- | --- |
| Ollama | Passed | Default profile passed |
| llama.cpp | Passed | Default profile passed |
| LM Studio | Passed | Reduced profile passed; default profile timed out |

Live llama.cpp cross-origin streaming, client Stop and a new request passed in Edge, Chrome, Playwright Firefox and WebKit. Playwright WebKit on Windows does not verify Safari on Apple platforms. The recorded workload does not establish server-side cancellation, leak freedom or production performance.

## Browser CORS diagnostics

A browser origin includes scheme, host and port. The demo at `http://127.0.0.1:4173` and a model endpoint on another port are different origins. A JSON POST generally requires a successful CORS preflight. For an OpenAI-compatible local server, inspect it without generating text:

```bash
curl -i --max-time 10 -X OPTIONS http://127.0.0.1:1234/v1/chat/completions \
  -H "Origin: http://127.0.0.1:4173" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: content-type"
```

For llama.cpp substitute its port; for Ollama use `http://127.0.0.1:11434/api/chat`. A successful preflight should permit the demo origin, POST and the requested headers. Actual responses must also permit the origin. Curl itself does not enforce browser CORS, and a successful preflight alone does not establish live browser compatibility. Check the browser network panel and the server's own CORS settings if the request fails. Keep servers bound to loopback and prefer narrowly scoped allowed origins rather than disabling browser security or exposing the server to the network.

### Recorded preflight results (2026-12-02)

| Server/configuration | HTTP status | Allow-Origin | Allow-Headers | POST allowed |
| --- | --- | --- | --- | --- |
| Ollama | 204 | http://127.0.0.1:4173 | Includes Content-Type | Yes |
| LM Studio before enabling CORS | 400 | Absent | Absent | Not confirmed |
| LM Studio after enabling CORS | 200 | * | * | Yes |
| llama.cpp | 200 | http://127.0.0.1:4173 | * | Yes |

llama.cpp also returned Access-Control-Allow-Credentials: true. Wildcard header permissions are sufficient for the tested non-credentialed JSON request; credentialed requests have additional CORS requirements. The observed origin values do not prove that other origins are denied. These are configuration-specific observations, not universal server defaults. The separate live browser checks are recorded in the [December 2 results](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-02.md).

## Run the same recovery check against your server

Run these commands from a repository checkout after `npm ci`. Test helpers are not shipped in the npm package. Start your local server and load a text chat model first. Use the exact model ID reported by that server.

Git Bash, Linux, or macOS:

```bash
MODEL_PROTOCOL=ollama MODEL_ENDPOINT=http://127.0.0.1:11434 MODEL_NAME=qwen2.5:0.5b npm run test:model:recovery
```

LM Studio, using the model from the recorded checks:

```bash
MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:1234/v1 MODEL_NAME=qwen2.5-7b-instruct-uncensored MODEL_TIMEOUT_MS=300000 npm run test:model:recovery
```

For llama.cpp or another compatible server, set `MODEL_ENDPOINT` to its actual address and `MODEL_NAME` to its served model ID. The OpenAI endpoint may include `/v1`; a prefix such as `/inference/v1` is preserved.

PowerShell:

```powershell
$env:MODEL_PROTOCOL = 'openai'
$env:MODEL_ENDPOINT = 'http://127.0.0.1:1234/v1'
$env:MODEL_NAME = 'qwen2.5-7b-instruct-uncensored'
$env:MODEL_TIMEOUT_MS = '300000'
npm.cmd run test:model:recovery
```

The command starts a temporary proxy on a random loopback port. It forwards the first text event, interrupts that connection, and lets the second response complete. It checks for exactly two attempts, one cut, one retry, and one reset. The server stays running. The old `test:ollama:recovery` command remains available.

The proxy only connects to HTTP on `127.0.0.1`, requires its generated token, rejects browser-origin requests, and forwards at most two model requests. It does not forward upstream credentials or follow redirects. This is a local development helper, not a production proxy. `MODEL_TIMEOUT_MS` covers generation and retry together; the helper does not speed up inference.

## Live iterator verification (upcoming 0.4.0)

From a repository checkout, with a model server running locally:

```bash
MODEL_PROTOCOL=ollama MODEL_ENDPOINT=http://127.0.0.1:11434 MODEL_NAME=qwen2.5:0.5b npm run test:stream-chat:model
```

PowerShell:

```powershell
$env:MODEL_PROTOCOL = 'ollama'
$env:MODEL_ENDPOINT = 'http://127.0.0.1:11434'
$env:MODEL_NAME = 'qwen2.5:0.5b'
npm.cmd run test:stream-chat:model
```

For LM Studio use protocol openai and endpoint http://127.0.0.1:1234/v1; for llama.cpp use its actual loopback port and exact served model ID. Set MODEL_SERVER_VERSION to the observed server version and increase MODEL_TIMEOUT_MS for slow inference. The command checks iterator completion, collectText, early break, caller cancellation, a fresh generation after cancellation and forced TCP recovery. It accepts only local HTTP endpoints at 127.0.0.1. Direct requests set a small native generation limit; the recovery proxy forwards only the minimal text payload, not generation settings.

The Live Ollama workflow runs on a weekly schedule, manual dispatch and pull requests that change the live harness or workflow. It uses a version-tagged official CPU Docker image and a small Qwen model. It records the actual server version, image digest, model listing, checkout SHA and scenario results. A workflow definition alone is not evidence that the current implementation passed a real model run. Client cancellation does not prove that inference ceased on the server.

## What to record

Save the commit SHA (`git rev-parse HEAD`), Node version (`node --version`), OS, server version, model ID, command, and PASS/FAIL output. Note whether the run was in Node or a browser. Do not include private prompts or credentials. A failed test needs its error and event sequence; it must not be recorded as verified support.

## Limits

- Text chat only: tool calls, image/audio inputs, and separate reasoning output are not supported by this check.
- The model may produce a different answer after retry. The earlier partial answer must be discarded on `reset`.
- A successful Node check does not verify browser CORS or browser access to local servers. Those require a separate live browser check.
- Slower or larger models need a suitable timeout and enough local memory. No model weights are installed or changed by these commands.
