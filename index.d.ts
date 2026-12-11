export type ModelProtocol = 'openai' | 'ollama';

export interface RetryContext {
  attempt: number;
  method: string;
  phase: 'fetch' | 'read';
}

export type RetryPredicate = (error: unknown, context: RetryContext) => boolean;
export type FetchImplementation = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  errorBodyTimeoutMs?: number;
  fetchImpl?: FetchImplementation;
  shouldRetryError?: RetryPredicate;
}

export interface ConsumingRequestOptions<T> extends RequestOptions {
  consume: (response: Response, signal: AbortSignal) => T | PromiseLike<T>;
}

export function reliableRequest<T>(input: string | URL, options: ConsumingRequestOptions<T>): Promise<T>;
export function reliableRequest(input: string | URL, options?: RequestOptions & { consume?: undefined }): Promise<Response>;

export type StreamEvent =
  | { type: 'attempt'; attempt: number }
  | { type: 'delta'; attempt: number; text: string }
  | { type: 'retry'; attempt: number; error: unknown; partial: boolean; delayMs: number }
  | { type: 'reset'; attempt: number }
  | { type: 'done'; attempt: number; finishReason?: string };

export interface ChatMessage {
  role: string;
  content: string;
}

export interface OpenAIRequestParams {
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  seed?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  stop?: string | readonly string[];
  logit_bias?: Record<string, number>;
}

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface OllamaRequestParams {
  options?: { readonly [key: string]: JsonValue };
  keep_alive?: string | number;
}

export interface StreamLocalChatOptions {
  endpoint: string | URL;
  protocol?: ModelProtocol;
  model: string;
  messages: ChatMessage[];
  requestParams?: OpenAIRequestParams | OllamaRequestParams;
  timeoutMs?: number;
  firstTextTimeoutMs?: number;
  idleTimeoutMs?: number;
  retries?: number;
  errorBodyTimeoutMs?: number;
  signal?: AbortSignal;
  onEvent: (event: StreamEvent) => void;
  headers?: HeadersInit;
  fetchImpl?: FetchImplementation;
  shouldRetryError?: RetryPredicate;
  allowRemoteRetries?: boolean;
  maxLineChars?: number;
  maxEventChars?: number;
}

export interface StreamResult {
  attempts: number;
  finishReason?: string;
}

export function streamLocalChat(options: StreamLocalChatOptions): Promise<StreamResult>;

export type CollectTextOptions = Omit<StreamLocalChatOptions, 'onEvent'> & { onEvent?: never };

export function collectText(options: CollectTextOptions): Promise<string>;

export type StreamChatOptions = Omit<StreamLocalChatOptions, 'onEvent'> & { onEvent?: never };

export interface StreamEventIterator extends AsyncIterator<StreamEvent, undefined, undefined> {
  [Symbol.asyncIterator](): StreamEventIterator;
  next(): Promise<IteratorResult<StreamEvent, undefined>>;
  return(): Promise<IteratorResult<StreamEvent, undefined>>;
  throw(reason?: unknown): Promise<IteratorResult<StreamEvent, undefined>>;
}

export function streamChat(options: StreamChatOptions): StreamEventIterator;

export interface StreamMetricsSnapshot {
  readonly attempts: number;
  readonly retries: number;
  readonly resets: number;
  readonly deltaEvents: number;
  readonly receivedCharacters: number;
  readonly visibleCharacters: number;
  readonly timeToFirstDeltaMs: number | null;
  readonly completed: boolean;
  readonly elapsedMs: number;
}

export interface StreamMetrics {
  record(event: StreamEvent): void;
  finish(): void;
  snapshot(): StreamMetricsSnapshot;
}

export function createStreamMetrics(options?: { now?: () => number }): StreamMetrics;

export class RequestTimeoutError extends Error {
  constructor(timeoutMs: number, message?: string);
  code: 'REQUEST_TIMEOUT';
  timeoutMs: number;
}

export class HttpError extends Error {
  constructor(response: Response, attempts: number, errorBodyTimeoutMs?: number);
  code: 'HTTP_ERROR';
  status: number;
  response: Response;
  attempts: number;
  discardBody(): Promise<void>;
}

export type StreamTimeoutPhase = 'first-text' | 'idle';

export class StreamTimeoutError extends Error {
  constructor(phase: StreamTimeoutPhase, timeoutMs: number);
  code: 'STREAM_TIMEOUT';
  phase: StreamTimeoutPhase;
  timeoutMs: number;
}

export class StreamInterruptedError extends Error {
  constructor(message?: string);
  code: 'STREAM_INTERRUPTED';
}

export class ModelRedirectError extends Error {
  constructor();
  code: 'MODEL_REDIRECT';
}

export class UnsupportedModelOutputError extends Error {
  constructor();
  code: 'UNSUPPORTED_MODEL_OUTPUT';
}

export class InvalidStreamEventError extends Error {
  constructor(protocol: ModelProtocol, field?: string);
  code: 'INVALID_STREAM_EVENT';
  field: string | undefined;
}

export class StreamLineTooLongError extends Error {
  constructor(maxLineChars: number);
  code: 'STREAM_LINE_TOO_LONG';
  maxLineChars: number;
}

export class StreamEventTooLongError extends Error {
  constructor(maxEventChars: number);
  code: 'STREAM_EVENT_TOO_LONG';
  maxEventChars: number;
}
