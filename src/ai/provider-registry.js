'use strict';

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/u;
const ALLOWED_MESSAGE_ROLES = new Set(['system', 'user', 'assistant', 'tool']);
const MAX_MESSAGE_CHARS = 16000;

class ProviderRegistry {
  constructor({ diagnostics = null } = {}) {
    this.diagnostics = diagnostics;
    this.providers = new Map();
  }

  register(id, adapter) {
    if (typeof id !== 'string' || !PROVIDER_ID_PATTERN.test(id)) {
      throw new TypeError('Provider id must be a lowercase slug between 2 and 64 characters');
    }
    if (!adapter || typeof adapter.generate !== 'function') {
      throw new TypeError('Provider adapter must expose an async generate(request) function');
    }
    if (this.providers.has(id)) throw new Error('Provider is already registered: ' + id);
    this.providers.set(id, adapter);
    return this;
  }

  has(id) {
    return this.providers.has(id);
  }

  get(id) {
    const adapter = this.providers.get(id);
    if (!adapter) throw new Error('Unknown AI provider: ' + id);
    return adapter;
  }

  list() {
    return [...this.providers.keys()].sort();
  }

  async generate(id, request = {}) {
    const adapter = this.get(id);
    if (!request || !Array.isArray(request.messages) || request.messages.length === 0) {
      throw new TypeError('AI request must contain a non-empty messages array');
    }

    const messages = request.messages.map((message, index) => {
      if (!message || !ALLOWED_MESSAGE_ROLES.has(message.role) ||
          typeof message.content !== 'string' || message.content.length > MAX_MESSAGE_CHARS) {
        throw new TypeError('Invalid AI message at index ' + index);
      }
      return { role: message.role, content: message.content };
    });

    let tools = null;
    if (request.tools !== undefined) {
      if (!Array.isArray(request.tools) || request.tools.length > 8 ||
          request.tools.some(tool => !tool || typeof tool !== 'object' || Array.isArray(tool)) ||
          JSON.stringify(request.tools).length > 8000) throw new TypeError('Invalid AI tools');
      tools = request.tools;
    }
    const started = performance.now();
    const emit = (level, event, context) => { try { if (this.diagnostics) this.diagnostics[level](event, context); } catch (_) {} };
    emit('info', 'REQUEST_STARTED', { provider: id });
    let response;
    try { response = await adapter.generate({
      model: typeof request.model === 'string' ? request.model : null,
      messages,
      tools,
      structured: request.structured !== false,
      temperature: Number.isFinite(request.temperature) ? request.temperature : null,
      maxOutputTokens: Number.isInteger(request.maxOutputTokens) ? request.maxOutputTokens : null,
      signal: request.signal || null
    }); } catch (error) {
      emit('error', 'REQUEST_FAILED', { provider: id, durationMs: performance.now() - started, httpStatus: error && error.status, error });
      throw error;
    }
    if (!response || typeof response.text !== 'string') {
      emit('warn', 'RESPONSE_INVALID', { provider: id, durationMs: performance.now() - started });
      throw new TypeError('AI provider response must contain a text string');
    }
    emit('info', 'REQUEST_COMPLETED', { provider: id, durationMs: performance.now() - started, inputTokens: response.usage && response.usage.promptTokens, outputTokens: response.usage && response.usage.completionTokens });

    return {
      provider: id,
      model: typeof response.model === 'string' ? response.model : request.model || null,
      text: response.text,
      toolCalls: Array.isArray(response.toolCalls) ? response.toolCalls : [],
      usage: response.usage || null
    };
  }
}

module.exports = { ProviderRegistry };
