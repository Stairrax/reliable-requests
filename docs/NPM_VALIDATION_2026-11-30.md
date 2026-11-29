# v0.2.0 package validation — 2026-11-30

PR [#12](https://github.com/Stairrax/reliable-requests/pull/12) was tested at `c1640f82179a02646a76055c32c02e61ea1a31bd` and squash-merged as `07b0550501945e80e6256eee367b24faf4009f9d`.

## Automated checks

- 78 runtime tests passed on Node 18 and 22 in GitHub Actions and on Node 24.22.3 in the development environment.
- The actual npm archive was installed in an isolated consumer project. Public exports, an HTTP request and HTTP error, Ollama NDJSON, OpenAI-compatible SSE, and stream metrics passed.
- TypeScript 5.9.3 accepted the valid consumer fixture and rejected all seven invalid fixtures in both NodeNext and Bundler modes.
- The installed-package checks also passed on Windows with Node 22 in GitHub Actions.
- Chromium, Firefox, and WebKit smoke tests passed, including loading the public entry.

## Maintainer's Windows check

The maintainer fetched and switched to `feat/npm-package`, ran `npm ci`, then `npm run check`. The supplied terminal output showed 78 passing tests, no failures, and successful archive/runtime/type checks. The archive contained 14 files and was reported as 19,649 bytes compressed. The exact local Node version and commit SHA were not captured in that output.

The first demo launch reported EADDRINUSE on port 4173. The maintainer subsequently opened the demo after being given the alternative command `DEMO_PORT=4174 npm run demo`. The screenshots do not show the port.

| Simulation | Status | Attempts | Retries | Resets | Visible characters | Elapsed | First text |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Interrupted response, then successful replacement | Completed | 2 | 1 | 1 | 109 | 3,558 ms | 2,089 ms |
| Cancellation during the second attempt | Stopped | 2 | 1 | 1 | 109 | 1,369 ms | 226 ms |

The completed run displayed only the replacement answer and logged removal of the previous partial text. The stopped run logged `Cancelled by user`; text already received remained visible. A static screenshot does not independently establish that no later text arrived.

These are simulated browser runs, not new live-model inference tests. Earlier live-model results remain in [the 2026-11-29 record](LIVE_TESTS_2026-11-29.md).

## Publication rehearsal

`npm publish --dry-run --ignore-scripts --json` completed without uploading anything. It listed 14 files, 19,552 compressed bytes in the Linux development environment, no bundled dependencies, and the MIT license. It also reported that registry login would be required for actual publication. The Windows archive size above is recorded separately; byte-for-byte equivalence was not checked.

The package remains `private: true`, version 0.2.0, with no npm publication or v0.2.0 GitHub release created by this work. A successful dry run does not establish permission to publish the name. The existing v0.1.0 release and GPL-3.0-only license were preserved.
