export class InvalidStreamEventError extends Error {
  constructor(protocol, field) {
    super('Invalid ' + (protocol === 'openai' ? 'OpenAI-compatible' : 'Ollama') + ' stream event' + (field ? ': ' + field : ''));
    this.name = 'InvalidStreamEventError';
    this.code = 'INVALID_STREAM_EVENT';
    this.field = field;
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalText = value => value === undefined || value === null || typeof value === 'string';

function requireField(condition, protocol, field) {
  if (!condition) throw new InvalidStreamEventError(protocol, field);
}

export function parseEvent(text, protocol) {
  let event;
  try { event = JSON.parse(text); }
  catch { throw new InvalidStreamEventError(protocol); }
  requireField(object(event), protocol, 'event');
  return event;
}

export function openaiChoice(event) {
  const protocol = 'openai';
  if (event.error != null) {
    requireField(typeof event.error === 'string' || object(event.error), protocol, 'error');
    if (object(event.error)) requireField(optionalText(event.error.message), protocol, 'error.message');
    throw new Error(typeof event.error === 'string' ? event.error : event.error.message || 'Model stream error');
  }
  if (event.choices === undefined) return undefined;
  requireField(Array.isArray(event.choices), protocol, 'choices');
  requireField(event.choices.length <= 1, protocol, 'choices (only one generation is supported)');
  if (!event.choices.length) return undefined;
  const choice = event.choices[0];
  requireField(object(choice), protocol, 'choices[]');
  requireField(choice.index === undefined || choice.index === 0, protocol, 'choice.index (only index 0 is supported)');
  requireField(optionalText(choice.finish_reason), protocol, 'finish_reason');
  if (choice.delta !== undefined && choice.delta !== null) {
    requireField(object(choice.delta), protocol, 'delta');
    requireField(optionalText(choice.delta.content), protocol, 'delta.content');
    requireField(optionalText(choice.delta.role), protocol, 'delta.role');
    requireField(choice.delta.tool_calls == null || Array.isArray(choice.delta.tool_calls), protocol, 'delta.tool_calls');
    requireField(choice.delta.function_call == null || object(choice.delta.function_call), protocol, 'delta.function_call');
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
  requireField(optionalText(event.done_reason), protocol, 'done_reason');
  if (event.message === undefined || event.message === null) return undefined;
  requireField(object(event.message), protocol, 'message');
  requireField(optionalText(event.message.content), protocol, 'message.content');
  requireField(optionalText(event.message.role), protocol, 'message.role');
  requireField(event.message.tool_calls == null || Array.isArray(event.message.tool_calls), protocol, 'message.tool_calls');
  return event.message;
}
