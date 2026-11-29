# Live model checks — 2026-11-29

These checks were run manually by the maintainer on Windows. Results below were transcribed from terminal output and browser screenshots supplied during the session; they were not live-model runs in CI.

## Environment

| Item | Observed value |
| --- | --- |
| OS / terminal | Windows; terminal prompt identified UCRT64 (Bash syntax) |
| Ollama | 0.40.16, from the server startup log |
| Ollama model | `qwen2.5:0.5b`, model ID `a8b0c5157701`, listed size 397 MB |
| Ollama compute | CPU; startup log reported 7.9 GiB total memory and 2.1 GiB available |
| Ollama endpoint | `http://127.0.0.1:11434` |
| LM Studio | Version not recorded |
| LM Studio model ID | `qwen2.5-7b-instruct-uncensored`; quantization and runtime not recorded |
| LM Studio endpoint | `http://127.0.0.1:1234/v1` |
| Node.js / browser versions | Not recorded for these manual runs |
| Tested checkout SHA | Not captured; terminal showed branch `main` |

The tested checkout cannot be attributed to a specific commit without its SHA. Automated CI results elsewhere in this repository are separate evidence.

## Results

| Server | Scenario | Evidence | Result |
| --- | --- | --- | --- |
| Ollama | Normal text stream in Node.js | 40 text chunks; 1 attempt; 0 resets; 4,292 ms | PASS reported by script |
| Ollama | Deliberate TCP interruption after text arrives | 2 attempts; 1 forced cut; 1 retry; 1 reset; 309 final visible characters; 2,042 ms | PASS reported by recovery script |
| LM Studio | Normal text stream in Node.js | 22 text chunks; 1 attempt; 0 resets; 34,510 ms | PASS reported by script |
| LM Studio | Browser generation followed by Stop | `Stopped`; `Cancelled by user`; 1 attempt; 0 retries; 0 resets; 60 visible characters; first text at 4,957 ms; elapsed 9,740 ms | Cancellation state observed in screenshot |
| LM Studio | New request after Stop | `Completed`; 1 attempt; 0 retries; 0 resets; 12 visible characters; first text at 3,038 ms; elapsed 5,221 ms | Completion observed in screenshot |

The Ollama recovery log showed:

```text
Generation attempt 1
First connection interrupted: retrying safely
RESET: discarded partial text before the new answer
Generation attempt 2
Second generation completed
PASS: 2 attempts, 1 real connection cut, 1 retry, 1 reset.
```

The browser cancellation prompt was “Объясни устройство HTTP в двадцати пунктах”. The next prompt was “Ответь одним словом: привет”; the displayed response was “Здравствуйте”.

## Reproduction commands

Run from the repository directory with the relevant model server running. These commands use Bash environment-variable syntax.

### Ollama smoke test

```bash
MODEL_PROTOCOL=ollama MODEL_NAME=qwen2.5:0.5b npm run test:model
```

### Ollama interruption recovery

```bash
MODEL_NAME=qwen2.5:0.5b npm run test:ollama:recovery
```

This test interrupts a connection through the local fault proxy; it does not stop the Ollama server.

### LM Studio smoke test

```bash
MODEL_PROTOCOL=openai MODEL_ENDPOINT=http://127.0.0.1:1234/v1 MODEL_NAME=qwen2.5-7b-instruct-uncensored MODEL_TIMEOUT_MS=300000 npm run test:model
```

### Browser cancellation and next request

Run `npm run demo`, open `http://127.0.0.1:4173`, select **Live local model** and **OpenAI-compatible**, and enter the LM Studio endpoint and model ID above. Start the longer prompt, press **Stop** after text appears, then submit the short prompt and wait for **Completed**.

## Setup observations

- Ollama initially did not answer on port 11434. After a foreground `ollama serve` process was kept running in a separate terminal, listing models and generating responses succeeded.
- The LM Studio API initially did not answer on port 1234; it subsequently returned its model list and passed the Node.js test.
- The first browser attempt failed with `Failed to fetch`: 3 attempts, 2 retries, no visible text, and 1,786 ms elapsed. The next successful screenshots followed advice to enable **Enable CORS** in LM Studio. The final setting and browser console were not captured, so CORS was a suspected cause rather than a conclusively diagnosed one. Node.js success alone does not verify browser access.

## Limits and remaining checks

These are individual functional runs, not performance benchmarks or a compatibility guarantee. Timings may include model loading; warm/cold state was not recorded. Text chunks are not model tokens. Model answer quality was not evaluated.

The cancellation screenshot confirms client UI state, not that the inference server stopped computing. It also does not establish a measured observation period with no late text.

Still unverified in this session:

- LM Studio recovery after a deliberately interrupted stream.
- Live inference across a named browser/version matrix.
- Very long answers, repeated stress runs, and sustained memory behavior.
- Live timeout handling and server-side cancellation of computation.
- llama.cpp; earlier checks recorded elsewhere were not repeated here.

For future runs, capture `git rev-parse HEAD`, `node --version`, server and browser versions, model quantization, and whether the model was already loaded.
