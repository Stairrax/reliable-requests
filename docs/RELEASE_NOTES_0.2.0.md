# reliable-requests 0.2.0

Published to [npm](https://www.npmjs.com/package/reliable-requests/v/0.2.0) on 2026-11-30. Install with `npm install reliable-requests`.

This release adds an installable ESM package with one public entry and TypeScript declarations. Existing HTTP request and local-model streaming behavior is preserved.

## Changes

- Import `reliableRequest`, `streamLocalChat`, `createStreamMetrics`, and public error classes from `reliable-requests`.
- Get TypeScript inference for response consumers and event-specific fields without adding a runtime dependency or compiling the library.
- Install a compact package containing the JavaScript modules, declarations, usage guide, changelog, README, and MIT license.
- Verify the actual archive in an isolated application, including Windows installation and NodeNext/Bundler type resolution.

## Compatibility

Requires modern Fetch APIs and Node.js 18+ or a modern browser. The package is ESM-only. Browser package imports require a bundler or import map. Internal `src/` paths are not package exports; applications using checkout-relative paths should switch to the package entry.

Version 0.2.0 uses MIT. The existing v0.1.0 release remains GPL-3.0-only.

## Validation and limits

The 78 runtime tests, installed-package checks, and Chromium/Firefox/WebKit smoke checks passed. The maintainer also verified the package checks and simulated recovery/cancellation on Windows. See [the validation record](NPM_VALIDATION_2026-11-30.md).

Model retries start a new generation; callers must handle `reset`. Text-only output is supported. Live forced-interruption recovery with LM Studio and llama.cpp remains unverified. No new live-model checks were performed for the packaging changes.
