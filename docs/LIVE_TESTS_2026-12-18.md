# 0.4.0 pre-release validation — December 18, 2026

All results below refer to [`6ad8516e1debd8be98bfa7fada12623ff6ba5530`](https://github.com/Stairrax/reliable-requests/commit/6ad8516e1debd8be98bfa7fada12623ff6ba5530) (main after PR #33), with package version 0.3.1 still in the manifest. The upcoming 0.4.0 APIs were tested from the checkout, not from the published npm package.

## Real local models

The [December 14 scheduled Live Ollama run](https://github.com/Stairrax/reliable-requests/actions/runs/49393477799) passed on Linux x64, Node 22.23.5, Ollama 0.40.16, Qwen2.5 0.5B Q4_K_M (model digest prefix a8b0c5157701). The maintainer subsequently supplied Windows x64 terminal output for LM Studio and a directly launched llama.cpp server using Node 24.22.1 and the same checkout.

| Environment | Server/model | Result |
| --- | --- | --- |
| Linux, GitHub Actions | Ollama 0.40.16; qwen2.5:0.5b | Callback smoke + all six iterator scenarios passed |
| Windows, maintainer | LM Studio; qwen2.5-7b-instruct-uncensored | All six iterator scenarios passed |
| Windows, maintainer | llama.cpp, LM Studio AVX2 backend directory version 2.86.1, launched as a standalone server; Qwen2.5 7B Q3_K_S GGUF | All six iterator scenarios passed |

The Windows server version fields were not recorded. The backend directory version is a distribution identifier, not a confirmed upstream llama.cpp version. The local model file path is omitted from this public record. The Windows runs used the OpenAI-compatible protocol; Ollama used its native protocol.

### Iterator scenario timings (milliseconds)

| Scenario | Ollama | LM Studio | llama.cpp |
| --- | ---: | ---: | ---: |
| iterator-completion | 1990 | 64898 | 8258 |
| collect-text | 503 | 11036 | 6532 |
| iterator-break | 38 | 617 | 579 |
| caller-abort | 88 | 840 | 3649 |
| fresh-generation-after-cancel | 1925 | 13407 | 7645 |
| iterator-forced-recovery | 1593 | 9842 | 8178 |

All entries passed. The separate Ollama callback smoke completed in 3226 ms (74 text chunks, one attempt, zero resets). The forced-recovery harness asserts two requests, one TCP cut and the ordered retry/reset/fresh-generation sequence. It verifies nonempty fresh output and valid completion, not identical content after retry.

Reproduce from a checkout using the commands in [Model compatibility](MODEL_COMPATIBILITY.md), with the exact installed model ID and appropriate local timeout. The command is `npm run test:stream-chat:model` (or `npm.cmd run test:stream-chat:model` on PowerShell if npm.ps1 is blocked). These are single-run observations with different hardware, model sizes and output lengths, not a performance comparison. Client cancellation does not prove that inference ceased on the model server.

## Automated and exploratory checks

The [Node/Windows workflow](https://github.com/Stairrax/reliable-requests/actions/runs/48743836459) and [browser workflow](https://github.com/Stairrax/reliable-requests/actions/runs/48743836530) passed at this commit: Node 18/22/24, Windows package validation, Chromium, Firefox and WebKit.

A fresh Linux source snapshot was reconstructed from GitHub with all 80 file blob hashes verified. Local checks used Node 24.24.0:

- `npm test`: 242/242 passed after restoring local Git metadata required by the stress CLI tests (the original snapshot had no .git directory).
- `npm run test:package`: passed; 18 files, 38,503 compressed bytes, zero runtime dependencies, consumer runtime checks and 13 negative type fixtures in each of NodeNext and Bundler modes.
- `npm run test:stream-chat:stress`: one million deltas in approximately 1.53 s; 10,000 start/return cycles in approximately 0.60 s; 150 simultaneous cancellations in approximately 13 ms, with caller abort listeners dropping from 150 to zero. Heap after forced GC was about 6.93 MiB initially and 7.39 MiB at one million deltas. This is a bounded synthetic observation, not proof of leak freedom.
- A temporary exploratory HTTP harness (not part of the repository test suite) passed 80/80 cases: eight scenarios × two protocols × five rounds. It used loopback fixture servers, not inference engines. Scenarios covered two consecutive TCP cuts, a cut before text, incomplete framing at graceful EOF, incomplete framing at TCP interruption, cancellation during backoff, a slow consumer, idle timeout, and collectText reset. The first run exposed an incorrect fixture expectation: Ollama parses a trailing NDJSON line on graceful EOF, so malformed JSON correctly produces a terminal InvalidStreamEventError; SSE discards an unfinished event. The corrected harness checked both behaviors and the separate abrupt interruption case. No runtime source was changed.

## Remaining scope

No new blocking defect was observed in these runs. This does not certify every model, server version, operating system, browser or arbitrary transport. Extended live resource workloads, full-size LM Studio stress (the earlier default profile timed out), Apple Safari, broader generation-parameter coverage and an independent external integration trial remain open. The exact release commit, manifest and archive must still pass the release checks before publishing 0.4.0.
