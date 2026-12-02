# Changelog

## Unreleased

- Add optional first-text and text-idle deadlines for model streams with a distinct public `StreamTimeoutError`, leaving existing timeout and retry behavior unchanged when omitted.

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
