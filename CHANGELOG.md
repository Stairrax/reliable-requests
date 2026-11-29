# Changelog

## 0.2.0 — Unreleased

- Add the public `reliable-requests` entry for HTTP requests, local model streams, metrics, and public error classes. Internal module paths are not package exports.
- Include TypeScript declarations with inferred `consume` results and discriminated stream events. Runtime code remains JavaScript with no runtime dependencies.
- Define the ESM package contents and verify an installed npm archive in a clean consumer project, including NodeNext and Bundler type resolution.
- Use MIT for the current source and forthcoming package. The existing v0.1.0 tag and release retain GPL-3.0-only.
- Preserve the existing request, retry, reset, and cancellation behavior.

## 0.1.0

Initial GitHub release: HTTP request deadlines and retries, Ollama/OpenAI-compatible streams, reset events, metrics, and the browser demo. Released under GPL-3.0-only; not published to npm.
