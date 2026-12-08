'use strict';

// The caller explicitly selects the endpoint. Do not follow redirects with
// credentials or include response bodies in error messages.
function retryAfterMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60000, Math.ceil(seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(60000, Math.max(0, date - Date.now())) : null;
}
function createOpenAICompatibleProvider({ baseUrl, apiKey = '', fetchImpl = fetch } = {}) {
  if (!baseUrl || typeof fetchImpl !== 'function') throw new TypeError('A base URL and fetch implementation are required');
  const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  return {
    async generate(request) {
      if (Array.isArray(request.tools) && request.tools.length) {
        const error = new TypeError('OpenAI-compatible tool execution is not connected for this adapter');
        error.code = 'AI_PROVIDER_TOOLS_UNSUPPORTED';
        throw error;
      }
      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const isGroqGptOss = isGroq && /^openai\/gpt-oss-(?:20b|120b)$/u.test(request.model || '');
      const tokenLimit = isGroq ? { max_completion_tokens: request.maxOutputTokens }
        : { max_tokens: request.maxOutputTokens };
      const responseBody = {
        model: request.model, messages: request.messages,
        temperature: request.temperature, ...tokenLimit, stream: false,
        ...(isGroqGptOss ? { reasoning_effort: 'low', include_reasoning: false } : {}),
        ...(request.structured === false ? {} : { response_format: { type: 'json_object' } })
      };
      const response = await fetchImpl(endpoint, {
        method: 'POST', headers, redirect: 'error', signal: request.signal,
        body: JSON.stringify(responseBody)
      });
      if (!response.ok) {
        const error = new Error(`AI provider HTTP ${response.status}`);
        error.status = response.status;
        Object.assign(error, await readProviderErrorMetadata(response));
        const retry = retryAfterMs(response.headers && response.headers.get('retry-after'));
        if (retry !== null) error.retryAfterMs = retry;
        throw error;
      }
      // Bound response memory even for a misbehaving endpoint.
      const reader = response.body && response.body.getReader();
      if (!reader) throw new Error('AI provider response body unavailable');
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.length;
          if (bytes > 65536) { await reader.cancel(); throw new Error('AI provider response too large'); }
          text += decoder.decode(part.value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
      let data;
      try { data = JSON.parse(text); } catch (_) { throw new Error('Invalid AI provider JSON'); }
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof content !== 'string' || content.length > 2048) throw new Error('Invalid AI provider response');
      return { text: content, model: typeof data.model === 'string' ? data.model.slice(0, 128) : request.model,
        usage: data.usage && typeof data.usage === 'object' ? {
          promptTokens: Number.isFinite(data.usage.prompt_tokens) ? data.usage.prompt_tokens : null,
          completionTokens: Number.isFinite(data.usage.completion_tokens) ? data.usage.completion_tokens : null
        } : null };
    }
  };
}
module.exports = { createOpenAICompatibleProvider, retryAfterMs };
