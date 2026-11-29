const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export class InvalidStreamEventError extends Error {
  constructor(protocol, field) {
    super('Invalid ' + (protocol === 'openai' ? 'OpenAI-compatible' : 'Ollama') + ' stream event' + (field ? ': ' + field : ''));
    this.name = 'InvalidStreamEventError';
    this.code = 'INVALID_STREAM_EVENT';
    this.protocol = protocol;
    this.field = field;
  }
}

function parse(raw, protocol) {
  let event;
  try { event = JSON.parse(raw); }
  catch { throw new InvalidStreamEventError(protocol); }
  if (!object(event)) throw new InvalidStreamEventError(protocol);
  return event;
}

function optional(value, predicate, protocol, field, nullable = true) {
  if (value === undefined || (nullable && value === null)) return;
  if (!predicate(value)) throw new InvalidStreamEventError(protocol, field);
}

const string = value => typeof value === 'string';

function modelError(event, protocol) {
  optional(event.error, value => string(value) || object(value), protocol, 'error');
  if (object(event.error)) optional(event.error.message, string, protocol, 'error.message');
  if (event.error) throw new Error(string(event.error) ? event.error : event.error.message || 'Model stream error');
}

export function openAiEvent(raw) {
  const protocol = 'openai';
  const event = parse(raw, protocol);
  modelError(event, protocol);
  optional(event.choices, Array.isArray, protocol, 'choices', false);
  const choices = event.choices || [];
  let toolOutput = false;
  for (const choice of choices) {
    if (!object(choice)) throw new InvalidStreamEventError(protocol, 'choices[]');
    optional(choice.finish_reason, string, protocol, 'finish_reason');
    optional(choice.delta, object, protocol, 'delta');
    const delta = choice.delta;
    optional(delta?.content, string, protocol, 'delta.content');
    optional(delta?.role, string, protocol, 'delta.role');
    optional(delta?.tool_calls, Array.isArray, protocol, 'delta.tool_calls');
    optional(delta?.function_call, object, protocol, 'delta.function_call');
    if (delta?.tool_calls?.length || delta?.function_call ||
        choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call') toolOutput = true;
  }
  return { content: choices[0]?.delta?.content, finishReason: choices[0]?.finish_reason, toolOutput };
}

export function ollamaEvent(raw) {
  const protocol = 'ollama';
  const event = parse(raw, protocol);
  modelError(event, protocol);
  optional(event.done, value => typeof value === 'boolean', protocol, 'done', false);
  optional(event.done_reason, string, protocol, 'done_reason');
  optional(event.message, object, protocol, 'message');
  optional(event.message?.content, string, protocol, 'message.content', false);
  optional(event.message?.role, string, protocol, 'message.role');
  optional(event.message?.tool_calls, Array.isArray, protocol, 'message.tool_calls');
  return {
    content: event.message?.content,
    finishReason: event.done_reason,
    complete: event.done === true,
    toolOutput: Boolean(event.message?.tool_calls?.length),
  };
}
