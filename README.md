# reliable-requests

[![Tests](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Stairrax/reliable-requests/actions/workflows/test.yml)
[![Browser demo](https://github.com/Stairrax/reliable-requests/actions/workflows/browser.yml/badge.svg?branch=main)](https://github.com/Stairrax/reliable-requests/actions/workflows/browser.yml)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Small JavaScript helpers for reliable HTTP requests and interrupted local AI streams.** Runs in modern browsers and Node.js 18+, with no runtime dependencies.

When a text stream breaks, `streamLocalChat` can start a fresh generation and emit **`reset`**, so an app does not mix the unfinished old answer with the new one.

- Ollama and OpenAI-compatible endpoints (LM Studio, llama.cpp).
- One total deadline, cancellation, and a shared jittered retry policy that respects Retry-After.
- Incremental SSE event parsing with multiline data and bounded line/event sizes.
- Interactive demo, diagnostic metrics, and real-HTTP failure tests.

> A retry **restarts** the generation; it cannot continue the same answer or guarantee identical text. Model calls may use additional compute or cost money. Remote automatic retries require explicit opt-in. The first version handles text only.

## Quick start

Clone the repository and switch to the project directory:

```bash
git clone https://github.com/Stairrax/reliable-requests.git
cd reliable-requests
npm ci
npm run check
npm run demo
```

Open **http://127.0.0.1:4173**. Select **Simulate interruption** to see a partial response discarded and replaced. No model or GPU is required for the demo.

To test a real model, start Ollama and install a model (for example `ollama pull qwen2.5:0.5b`):

```bash
MODEL_NAME=qwen2.5:0.5b npm run test:model
MODEL_NAME=qwen2.5:0.5b npm run test:ollama:recovery
```

The second command deliberately breaks one **local** Ollama connection, then checks for a retry and reset. It does not stop Ollama. These examples use **Git Bash** on Windows, macOS, or Linux; see the guide for PowerShell.

## Use in JavaScript

Version **0.2.0 is being prepared for npm**. Until publication, create an installable archive from this branch:

```bash
npm ci
npm run check
npm pack
```

In a separate application, install that archive:

```bash
npm install /path/to/reliable-requests-0.2.0.tgz
```

The package is ESM-only. Use an ES module (`.mjs` or a project with `"type": "module"`):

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

Also included: `reliableRequest` for regular fetch calls and `createStreamMetrics` for local diagnostics. All public functions and errors are exported from `reliable-requests`; imports into `src/` are not supported by the package.

For LM Studio, use `protocol: 'openai'`, `endpoint: 'http://127.0.0.1:1234/v1'`, and your installed model's identifier. Browser applications also need the local server to allow their origin through CORS. Use a bundler or an import map for browser package imports.

To cancel, pass an `AbortController`'s `signal` and call `controller.abort()`. The promise rejects with `AbortError`. Keep the `reset` handler: a retry starts a new answer.

TypeScript declarations ship with the package; no TypeScript runtime or compilation of this library is needed. Consumer projects need Fetch API types, usually `"lib": ["ES2022", "DOM", "DOM.Iterable"]` in their TypeScript configuration.

## Documentation

- [Changes in 0.2.0](CHANGELOG.md) · [Release checklist](docs/RELEASING.md)
- [Detailed usage, API, and PowerShell instructions](docs/USAGE.md)
- [Live model checks: Ollama and LM Studio, 2026-11-29](docs/LIVE_TESTS_2026-11-29.md)
- [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**Status:** early open-source implementation. Automated tests cover Node.js 18/22 and simulated demo flows in Chromium, Firefox, and WebKit. A Windows user verified live Qwen 2.5 0.5B responses, Stop, and recovery from a deliberately cut TCP connection, plus a normal streamed llama.cpp response with Qwen 2.5 0.5B. On 2026-11-29, manual Windows checks also confirmed LM Studio text streaming with `qwen2.5-7b-instruct-uncensored` in Node.js, plus browser Stop and a subsequent completed request; see the [run record and its limits](docs/LIVE_TESTS_2026-11-29.md). Live interruption recovery with LM Studio and llama.cpp, live cross-browser inference, other models, and very long responses still need testing.

## Acknowledgements

Thanks to [TaKeSh13](https://github.com/TaKeSh13) for helping discuss and develop solutions for local stream completion and callback reliability in [PR #4](https://github.com/Stairrax/reliable-requests/pull/4).

## License

[MIT](LICENSE) © 2026 Stairrax. You may use, modify, and distribute this code, including in commercial and closed-source applications, provided you preserve the copyright and permission notices required by the license. The software is provided without warranty.
