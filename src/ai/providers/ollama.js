'use strict';

// Native Ollama client; no model pull or implicit provider switching. Responses
// and error messages are bounded and raw provider bodies are never logged.
function retryAfterMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60000, Math.ceil(seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(60000, Math.max(0, date - Date.now())) : null;
}
function createOllamaProvider({ baseUrl = 'http://127.0.0.1:11434', apiKey = '', timeoutMs = 10000, fetchImpl = fetch } = {}) {
  if (typeof baseUrl !== 'string' || !baseUrl || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 || typeof fetchImpl !== 'function') throw new TypeError('Invalid Ollama configuration');
  const base = baseUrl.replace(/\/+$/, '');
  async function request(path, { body, signal } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal && signal.aborted) throw new Error('Ollama request cancelled');
    if (signal) signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      const headers = {};
      if (body) headers['content-type'] = 'application/json';
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const response = await fetchImpl(base + path, { method: body ? 'POST' : 'GET', headers,
        body: body ? JSON.stringify(body) : undefined, signal: controller.signal, redirect: 'error' });
      if (!response.ok) { const e = new Error(`Ollama HTTP ${response.status}`); e.status = response.status; const retry = retryAfterMs(response.headers && response.headers.get('retry-after')); if (retry !== null) e.retryAfterMs = retry; throw e; }
      if (!response.body) throw new Error('Ollama response body unavailable');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.length;
          if (bytes > 262144) { await reader.cancel(); throw new Error('Ollama response too large'); }
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
      try { return JSON.parse(text); } catch (_) { throw new Error('Invalid Ollama response'); }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }
  async function listModels({ signal } = {}) {
    const data = await request('/api/tags', { signal });
    if (!data || !Array.isArray(data.models)) throw new Error('Invalid Ollama model list');
    return data.models.slice(0, 500).map(model => model && model.name).filter(name => typeof name === 'string' && name.length <= 128 && !/[\x00-\x1f\x7f]/.test(name));
  }
  return {
    listModels,
    async health(options) { await listModels(options); return { available: true }; },
    async generate(input) {
      if (!input || typeof input.model !== 'string' || !input.model || !Array.isArray(input.messages)) throw new TypeError('Ollama requires a model and messages');
      const messages = input.messages.map(message => {
        if (!message || typeof message !== 'object') return message;
        if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
          return {
            role: 'assistant',
            content: message.content,
            tool_calls: message.tool_calls.map(call => {
              const fn = call && call.function;
              if (!fn || typeof fn.name !== 'string' || typeof fn.arguments !== 'string') {
                throw new TypeError('Invalid internal Ollama tool-call history');
              }
              let argumentsObject;
              try { argumentsObject = JSON.parse(fn.arguments); } catch (_) {
                throw new TypeError('Invalid internal Ollama tool-call arguments');
              }
              if (!argumentsObject || typeof argumentsObject !== 'object' || Array.isArray(argumentsObject)) {
                throw new TypeError('Invalid internal Ollama tool-call arguments');
              }
              return { function: { name: fn.name, arguments: argumentsObject } };
            })
          };
        }
        if (message.role === 'tool') {
          if (typeof message.name !== 'string' || !message.name) {
            throw new TypeError('Invalid internal Ollama tool result');
          }
          // Ollama represents tool results with tool_name; its ChatMessage
          // contract does not use the OpenAI "name" field on role=tool.
          return { role: 'tool', content: message.content, tool_name: message.name };
        }
        return message;
      });
      const body = { model: input.model, messages, stream: false,
        options: { temperature: input.temperature ?? 0, num_predict: input.maxOutputTokens ?? 128 } };
      if (input.structured !== false) body.format = 'json';
      if (Array.isArray(input.tools) && input.tools.length) body.tools = input.tools;
      const data = await request('/api/chat', { body, signal: input.signal });
      const message = data && data.message;
      if (!message || typeof message.content !== 'string' || message.content.length > 16384) throw new Error('Invalid Ollama chat response');
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (calls.length > 4 || calls.some(call => !call || !call.function || typeof call.function.name !== 'string' ||
          !call.function.arguments || typeof call.function.arguments !== 'object' || Array.isArray(call.function.arguments))) throw new Error('Invalid Ollama tool calls');
      return { text: message.content, model: typeof data.model === 'string' ? data.model.slice(0, 128) : input.model,
        toolCalls: calls.map(call => ({ name: call.function.name.slice(0, 128), arguments: call.function.arguments })),
        usage: { promptTokens: Number.isFinite(data.prompt_eval_count) ? data.prompt_eval_count : null,
          completionTokens: Number.isFinite(data.eval_count) ? data.eval_count : null,
          totalDurationNs: Number.isFinite(data.total_duration) ? data.total_duration : null } };
    }
  };
}
module.exports = { createOllamaProvider, retryAfterMs };
