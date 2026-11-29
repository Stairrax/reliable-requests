export class InvalidStreamEventError extends Error {
  constructor(protocol, field) {
    super('Invalid ' + (protocol === 'openai' ? 'OpenAI-compatible' : 'Ollama') + ' stream event' + (field ? ': ' + field : ''));
    this.name = 'InvalidStreamEventError';
    this.code = 'INVALID_STREAM_EVENT';
    this.field = field;
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isOptionalText = value => value === undefined || value === null || typeof value === 'string';

function requireField(condition, protocol, field) {
  if (!condition) throw new InvalidStreamEventError(protocol, field);
}

export function parseEvent(text, protocol) {
  let event;
  try {
    event = JSON.parse(text);
  } catch {
    throw new InvalidStreamEventError(protocol);
  }
  requireField(isObject(event), protocol, 'event');
  return event;
}

export function openaiChoice(event) {
  const protocol = 'openai';
  if (event.error != null) {
    requireField(typeof event.error === 'string' || isObject(event.error), protocol, 'error');
    if (isObject(event.error)) requireField(isOptionalText(event.error.message), protocol, 'error.message');
    throw new Error(typeof event.error === 'string' ? event.error : event.error.message || 'Model stream error');
  }
  if (event.choices === undefined) return undefined;
  requireField(Array.isArray(event.choices), protocol, 'choices');
  requireField(event.choices.length <= 1, protocol, 'choices (only one generation is supported)');
  if (!event.choices.length) return undefined;
  const choice = event.choices[0];
  requireField(isObject(choice), protocol, 'choices[]');
  requireField(choice.index === undefined || choice.index === 0, protocol, 'choice.index (only index 0 is supported)');
  requireField(isOptionalText(choice.finish_reason), protocol, 'finish_reason');
  const { delta } = choice;
  if (delta != null) {
    requireField(isObject(delta), protocol, 'delta');
    requireField(isOptionalText(delta.content), protocol, 'delta.content');
    requireField(isOptionalText(delta.role), protocol, 'delta.role');
    requireField(delta.tool_calls == null || Array.isArray(delta.tool_calls), protocol, 'delta.tool_calls');
    requireField(delta.function_call == null || isObject(delta.function_call), protocol, 'delta.function_call');
  }
  return choice;
}

export function ollamaMessage(event) {
  const protocol = 'ollama';
  if (event.error != null) {
    requireField(typeof event.error === 'string', protocol, 'error');
    throw new Error(event.error);
  }
  requireField(event.done === undefined || typeof event.done === 'boolean', protocol, 'done');
  requireField(isOptionalText(event.done_reason), protocol, 'done_reason');
  const { message } = event;
  if (message == null) return undefined;
  requireField(isObject(message), protocol, 'message');
  requireField(isOptionalText(message.content), protocol, 'message.content');
  requireField(isOptionalText(message.role), protocol, 'message.role');
  requireField(message.tool_calls == null || Array.isArray(message.tool_calls), protocol, 'message.tool_calls');
  return message;
}
