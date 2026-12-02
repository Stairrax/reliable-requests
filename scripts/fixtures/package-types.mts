import {
  reliableRequest, streamLocalChat, createStreamMetrics,
  HttpError, RequestTimeoutError, StreamInterruptedError, ModelRedirectError,
  UnsupportedModelOutputError, InvalidStreamEventError,
  StreamLineTooLongError, StreamEventTooLongError, StreamTimeoutError, type StreamTimeoutPhase,
  type StreamEvent, type StreamResult, type FetchImplementation,
} from 'reliable-requests';

const fetchImpl: FetchImplementation = fetch;
const response: Response = await reliableRequest('https://example.com', { fetchImpl });
const text: string = await reliableRequest(new URL('https://example.com'), {
  consume: (response, signal) => {
    const aborted: boolean = signal.aborted;
    return aborted ? '' : response.text();
  },
});
const status: number = await reliableRequest('https://example.com', { consume: response => response.status });
const metrics = createStreamMetrics({ now: () => 0 });
const result: StreamResult = await streamLocalChat({
  endpoint: new URL('http://localhost:11434'), protocol: 'ollama', model: 'fixture',
  messages: [{ role: 'user', content: text }],
  signal: new AbortController().signal,
  firstTextTimeoutMs: 5000, idleTimeoutMs: 1000,
  headers: new Headers(), maxLineChars: 1024, maxEventChars: 2048,
  fetchImpl, allowRemoteRetries: false,
  shouldRetryError(error, context) {
    const phase: 'fetch' | 'read' = context.phase;
    return error instanceof TypeError && phase === 'read';
  },
  onEvent(event) {
    metrics.record(event);
    switch (event.type) {
      case 'attempt': case 'reset': { const attempt: number = event.attempt; break; }
      case 'delta': { const delta: string = event.text; break; }
      case 'retry': {
        const error: unknown = event.error;
        const delay: number = event.delayMs;
        const partial: boolean = event.partial;
        break;
      }
      case 'done': { const reason: string | undefined = event.finishReason; break; }
      default: { const exhaustive: never = event; }
    }
  },
});
const event: StreamEvent = { type: 'done', attempt: result.attempts };
metrics.record(event);
metrics.finish();
const first: number | null = metrics.snapshot().timeToFirstDeltaMs;
const errors: Error[] = [
  new HttpError(response, 1), new RequestTimeoutError(1000),
  new StreamTimeoutError('idle', 1000), new StreamInterruptedError(), new ModelRedirectError(), new UnsupportedModelOutputError(),
  new InvalidStreamEventError('openai'), new StreamLineTooLongError(100), new StreamEventTooLongError(200),
];
const code: 'HTTP_ERROR' = new HttpError(response, 1).code;
const phase: StreamTimeoutPhase = new StreamTimeoutError('first-text', 100).phase;
const timeoutCode: 'STREAM_TIMEOUT' = new StreamTimeoutError('idle', 100).code;
