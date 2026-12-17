<div align="center">

<h1>reliable-requests</h1>

<strong>Recover from interrupted AI streams without mixing two different answers.</strong>

A lightweight recovery layer for text streams from local LLMs (Ollama, LM Studio, llama.cpp).<br>
No runtime dependencies. No telemetry. No framework required.

[![npm](https://img.shields.io/npm/v/reliable-requests)](https://www.npmjs.com/package/reliable-requests)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-types%20included-3178C6)](index.d.ts)

[![Tests](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml)
[![Browser demo](https://github.com/Stairrax/reliable-requests/actions/workflows/browser.yml/badge.svg?branch=main)](https://github.com/Stairrax/reliable-requests/actions/workflows/browser.yml)

[Quick start](#quick-start) &bull; [Demo](#try-the-demo) &bull; [Documentation](#documentation) &bull; [Contributing](#contributing)

</div>

![Browser demo: simulated interrupted response, retry, reset and successful fresh response](https://raw.githubusercontent.com/Stairrax/reliable-requests/main/docs/assets/recovery-demo.gif)

*Actual browser demo in simulation mode (no model needed); frames held for readability. [Try it yourself](#try-the-demo).*

---

## Why reliable-requests?

Local AI servers can stop responding halfway through an answer. Retrying without clearing the partial output can leave two unrelated generations mixed together.

reliable-requests makes recovery explicit: when a retry starts a new generation after partial output, the application receives a `reset` event.

- **Recover cleanly.** Discard the old partial answer before displaying the new one.
- **Stop waiting forever.** Keep one deadline across attempts, response reading and retry delays when using the streaming API.
- **Stay in control.** Cancel generation at any time. Remote model retries require explicit opt-in.
- **Keep it lightweight.** Native Fetch API, ESM, zero runtime dependencies.

## Features

- 🔄 Automatic restart of interrupted text streams with an explicit reset event
- 🔌 Ollama NDJSON and OpenAI-compatible SSE support
- ⏱️ Shared total deadline, optional first-text and idle deadlines, cancellation and jittered retries with Retry-After support
- 🧩 Incremental parsing of multiline SSE events and fragmented UTF-8
- 🛡️ Bounded protocol line and event sizes
- 📊 Optional local stream metrics without telemetry
- 📦 TypeScript declarations included
- 🧪 Automated tests, real HTTP fault injection and an interactive browser demo

## Requirements

- Node.js 18+ or a modern browser with Fetch API support
- An ES module environment; browser npm imports need a bundler or import map
- A running model server and an installed model for live AI requests only

The simulated demo and core automated tests do not require a model or GPU.

## Quick start

### 1. Install

```bash
npm install reliable-requests
```

### 2. Stream a local model

Start Ollama with an installed model, then run this example in an ES module:

```js
import { streamLocalChat } from 'reliable-requests';

let answer = '';

await streamLocalChat({
  endpoint: 'http://127.0.0.1:11434',
  protocol: 'ollama',
  model: 'qwen2.5:0.5b',
  messages: [{ role: 'user', content: 'Hello!' }],
  onEvent(event) {
    if (event.type === 'reset') answer = '';
    if (event.type === 'delta') answer += event.text;
    if (event.type === 'done') console.log(answer);
  },
});
```

Replace the model name with one you have installed. For LM Studio or llama.cpp, use `protocol: 'openai'` and your server's endpoint.

### 3. Get the final text only (since 0.4.0)

Version 0.4.0 adds `collectText`:

```js
import { collectText } from 'reliable-requests';

const answer = await collectText({
  endpoint: 'http://127.0.0.1:11434',
  protocol: 'ollama',
  model: 'qwen2.5:0.5b',
  messages: [{ role: 'user', content: 'Hello!' }],
});
```

It returns only the final successful generation, discarding partial text when a reset occurs. Use the event API for live text, partial output on failure or completion metadata.

### 4. Consume an asynchronous event stream (since 0.4.0)

`streamChat` provides the same recovery events as an async iterator. It is available starting with version 0.4.0.

```js
import { streamChat } from 'reliable-requests';

let answer = '';
for await (const event of streamChat({
  endpoint: 'http://127.0.0.1:11434',
  protocol: 'ollama',
  model: 'qwen2.5:0.5b',
  messages: [{ role: 'user', content: 'Hello!' }],
})) {
  if (event.type === 'reset') answer = '';
  if (event.type === 'delta') answer += event.text;
}
```

The iterator starts on its first `next()`, applies backpressure to library-side reading and cancels on early loop exit. The shared total deadline remains active during slow consumption. See the [stream contract](docs/STREAM_CONTRACT.md#async-iterator-contract-since-040) for precise buffering and cancellation semantics.

The package also exports the underlying HTTP helper `reliableRequest`:

```js
import { reliableRequest } from 'reliable-requests';

const data = await reliableRequest('https://example.com/api/data', {
  timeoutMs: 8_000,
  retries: 2,
  consume: response => response.json(),
});
```

Without a `consume` callback, the general HTTP wrapper's deadline ends when response headers arrive. See the [usage guide](docs/USAGE.md) for cancellation, TypeScript configuration and metrics.

For React, browser CORS, remote server integration and migration examples, see the [usage guide](docs/USAGE.md). To verify the async iterator against a real model, use the [live iterator checks](docs/MODEL_COMPATIBILITY.md#live-iterator-verification-since-040).

## Try the demo

```bash
git clone https://github.com/Stairrax/reliable-requests.git
cd reliable-requests
npm run demo
```

Open [localhost:4173](http://127.0.0.1:4173) and select **Simulate interruption**. Watch an unfinished answer disappear before a fresh generation is displayed.

Switch to **Live local model** to connect to your own model server. The server must allow the demo's browser origin through CORS.

## How it works

```mermaid
flowchart LR
    A[Start generation] --> B[Stream text]
    B --> C{Completed?}
    C -->|Yes| D[Done]
    C -->|Recoverable failure| E{Retry allowed?}
    E -->|Yes| F[Reset if partial text exists]
    F --> A
    E -->|No| G[Report error]
    C -->|Terminal failure| G
```

A retry starts a **new generation**, not a continuation of the old one. Results may differ, and another request may consume more compute or incur additional charges. Automatic retries of remote model requests require explicit permission.

OpenAI-compatible streams require a complete `[DONE]` event; Ollama streams require `done: true`. The library handles text-only generation and does not execute tool calls.

## Compatibility

| Server / protocol | Recorded environment (Windows) | Streaming / forced recovery |
| --- | --- | --- |
| Ollama / NDJSON | 0.40.16, Qwen 2.5 0.5B | Passed in [Nov 29 manual run](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-11-29.md) |
| LM Studio / SSE | CLI commit 43d4b26 (app version not captured), Qwen 2.5 7B | Passed in [Dec 2 manual run](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-02.md) |
| llama.cpp / SSE | 0.9.0-dev build 12212, Qwen 2.5 0.5B Q4_K_M | Passed in [Dec 2 manual run](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-02.md) |

The historical callback runs above are supplemented by the [December 18 validation record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-18.md): the pre-release async iterator and collectText passed all six live scenarios on Ollama (Linux CI), LM Studio (Windows), and a directly launched llama.cpp server (Windows), including forced TCP interruption. The separate Ollama callback smoke also passed.

Automated tests cover Node.js 18, 22 and 24, both protocols and simulated browser flows in Chromium, Firefox and WebKit. On Windows, live phase-timeout checks passed on all three servers, live llama.cpp browser checks passed in Edge, Chrome, Playwright Firefox and WebKit, and bounded stress checks passed on Ollama and llama.cpp and under a reduced profile on LM Studio (the default profile timed out). These are limited observations with Qwen models, not a guarantee of compatibility with every server, browser or model.

See the [November 29 live test record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-11-29.md), [December 2 recovery, browser, timeout and stress results](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-02.md) and [roadmap](https://github.com/Stairrax/reliable-requests/blob/main/ROADMAP.md) for the exact scope and remaining work.

## When to use something else

- General HTTP features: [Ky](https://github.com/sindresorhus/ky) or [p-retry](https://github.com/sindresorhus/p-retry) may fit better.
- Tool calls, structured output or multi-provider orchestration: consider the provider SDK or [AI SDK](https://ai-sdk.dev/).
- CommonJS: this package is ESM-only; use dynamic `import('reliable-requests')` in an async function.

## Versioning and stability

During 0.x, patches target compatible fixes; minor releases may change documented behavior. Breaking changes are called out with migration guidance. For 1.0 and later, the project intends to follow [Semantic Versioning 2.0.0](https://semver.org/): incompatible public API changes require a major version. Internal source paths are not public API.

Version 0.4.0 changes error-body lifetime, cancellation reasons, URL handling and adds generation options. See [CHANGELOG](CHANGELOG.md) for migration notes. Pin a known version if you depend on current 0.x behavior. No release date or support SLA is promised.

See the [roadmap](https://github.com/Stairrax/reliable-requests/blob/main/ROADMAP.md) for 1.0 readiness criteria.

## Testing

```bash
npm ci
npm run check
```

This runs the automated test suite and verifies the actual npm package, including TypeScript consumer checks.

For an installed Ollama model (Git Bash, macOS or Linux):

```bash
MODEL_NAME=qwen2.5:0.5b npm run test:model
MODEL_NAME=qwen2.5:0.5b npm run test:ollama:recovery
```

The recovery test deliberately cuts one local connection without stopping Ollama. For LM Studio and llama.cpp, use `npm run test:model:recovery` with `MODEL_PROTOCOL=openai`, the server endpoint and exact model ID. Use only a local, non-billable server. See the [model compatibility guide](docs/MODEL_COMPATIBILITY.md) for Bash and PowerShell commands.

## Project layout

```text
reliable-requests/
├── index.js             Public package entry
├── index.d.ts           TypeScript declarations
├── src/
│   ├── index.js         General HTTP wrapper
│   ├── local-chat.js    Model streaming and recovery
│   ├── stream-chat.js   Async event iterator
│   ├── sse.js           Incremental stream parsers
│   ├── stream-events.js Event validation
│   ├── retry.js         Shared retry policy
│   ├── endpoint.js      Endpoint validation
│   └── metrics.js       Local stream metrics
├── examples/            Browser demo and live model checks
├── test/                Unit and HTTP integration tests
├── scripts/             Browser and package checks
└── docs/                Detailed documentation
```

## Documentation

| Guide | Description |
| --- | --- |
| [Usage](docs/USAGE.md) | API, configuration, errors and examples |
| [Stream contract](docs/STREAM_CONTRACT.md) | Completion, retries and event ordering |
| [Model compatibility](docs/MODEL_COMPATIBILITY.md) | Live recovery checks for both protocols |
| [Roadmap](https://github.com/Stairrax/reliable-requests/blob/main/ROADMAP.md) | Current progress and planned improvements |
| [Changelog](CHANGELOG.md) | Release history |
| [Release checklist](https://github.com/Stairrax/reliable-requests/blob/main/docs/RELEASING.md) | Package release process |
| [December 18 validation record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-12-18.md) | Pre-release iterator, recovery, CI and resource results |
| [November 29 live test record](https://github.com/Stairrax/reliable-requests/blob/main/docs/LIVE_TESTS_2026-11-29.md) | Historical model compatibility checks |

## Contributing

Issues and pull requests are welcome. Bug reports, reproducible stream failures, tests and documentation improvements are especially useful.

Keep the runtime dependency-free, preserve explicit retry semantics, and read [CONTRIBUTING.md](https://github.com/Stairrax/reliable-requests/blob/main/CONTRIBUTING.md) before opening a PR. For vulnerability reports, see [SECURITY.md](https://github.com/Stairrax/reliable-requests/blob/main/SECURITY.md).

## Acknowledgements

Thanks to [TaKeSh13](https://github.com/GiTakeshi) for helping discuss and develop solutions for local stream completion and callback reliability in [PR #4](https://github.com/Stairrax/reliable-requests/pull/4).

## License

[MIT](LICENSE) &copy; 2026 Stairrax.

Free to use, modify and distribute, including in commercial and closed-source applications, subject to the MIT license. Provided without warranty.
