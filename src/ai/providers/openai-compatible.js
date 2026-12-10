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

function safeProviderToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,80}$/u.test(value) ? value : null;
}

async function readProviderErrorMetadata(response) {
  const metadata = {};
  const requestId = safeProviderToken(response.headers && response.headers.get('x-request-id'));
  if (requestId) metadata.providerRequestId = requestId;
  const reader = response.body && response.body.getReader();
  if (!reader) return metadata;
  const decoder = new TextDecoder();
  let text = '', bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 8192) {
        try { await reader.cancel(); } catch (_) {}
        return metadata;
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } catch (_) {
    return metadata;
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  try {
    const payload = JSON.parse(text);
    const detail = payload && payload.error && typeof payload.error === 'object' ? payload.error : null;
    if (!detail) return metadata;
    const type = safeProviderToken(detail.type);
    const code = safeProviderToken(detail.code);
    const param = safeProviderToken(detail.param);
    const failed = detail.failed_generation;
    const providerMessage = typeof detail.message === 'string' ? detail.message.slice(0, 512) : '';
    if (/\\b(?:requests?\\s+per\\s+day|rpd|tokens?\\s+per\\s+day|tpd|daily\\s+(?:request|token)\\s+(?:limit|quota)|per-day\\s+(?:request|token)\\s+(?:limit|quota))\\b/iu.test(providerMessage)) {
      metadata.providerQuotaScope = 'daily';
    }
    const failedText = typeof failed === 'string'
      ? failed
      : failed && typeof failed === 'object' && typeof failed.reason === 'string'
        ? failed.reason : '';
    if (type) metadata.providerErrorType = type;
    if (code) metadata.providerErrorCode = code;
    if (param && ['model', 'messages', 'temperature', 'max_tokens', 'max_completion_tokens',
      'response_format', 'reasoning_effort', 'include_reasoning'].includes(param)) {
      metadata.providerErrorParam = param;
    }
    if (failedText) {
      if (/not valid json|invalid json/iu.test(failedText)) metadata.providerToolFailureReason = 'invalid_arguments_json';
      else if (/not in request\.tools|unknown tool|tool.*not found/iu.test(failedText)) metadata.providerToolFailureReason = 'unknown_tool';
      else if (/did not call a tool|tool call is required/iu.test(failedText)) metadata.providerToolFailureReason = 'missing_tool_call';
      else if (/schema|arguments.*valid|argument.*match|validation/iu.test(failedText)) metadata.providerToolFailureReason = 'arguments_schema_mismatch';
      else metadata.providerToolFailureReason = 'tool_call_rejected';
    }
  } catch (_) {}
  return metadata;
}

function createOpenAICompatibleProvider({ baseUrl, apiKey = '', fetchImpl = fetch, reasoningEffort = null } = {}) {
  if (!baseUrl || typeof fetchImpl !== 'function') throw new TypeError('A base URL and fetch implementation are required');
  const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  let isGroq = false;
  try { isGroq = new URL(baseUrl).hostname === 'api.groq.com'; } catch (_) {}

  return {
    async generate(request) {
      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const isGroqGptOss = isGroq && /^openai\/gpt-oss-(?:20b|120b)$/u.test(request.model || '');
      const tokenLimit = isGroq ? { max_completion_tokens: request.maxOutputTokens }
        : { max_tokens: request.maxOutputTokens };
      const messages = request.messages.map(message => {
        if (!message || message.role !== 'tool') return message;
        // Internal messages keep the tool name for provider-neutral validation.
        // OpenAI Chat Completions expects tool_call_id and does not use "name".
        return { role: 'tool', content: message.content, tool_call_id: message.tool_call_id };
      });
      const responseBody = {
        model: request.model,
        messages,
        temperature: request.temperature,
        ...tokenLimit,
        stream: false,
        ...(isGroqGptOss ? { ...(['low', 'medium', 'high'].includes(reasoningEffort) ? { reasoning_effort: reasoningEffort } : {}), include_reasoning: false } : {}),
        ...(Array.isArray(request.tools) && request.tools.length
          ? { tools: request.tools, tool_choice: 'auto', ...(isGroqGptOss ? { parallel_tool_calls: false } : {}) } : {}),
        ...(request.structured === false || (Array.isArray(request.tools) && request.tools.length)
          ? {} : { response_format: { type: 'json_object' } })
      };
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: request.signal,
        body: JSON.stringify(responseBody)
      });
      if (!response.ok) {
        const error = new Error(`AI provider HTTP ${response.status}`);
        error.code = 'AI_PROVIDER_HTTP_ERROR';
        error.status = response.status;
        Object.assign(error, await readProviderErrorMetadata(response));
        const retry = retryAfterMs(response.headers && response.headers.get('retry-after'));
        if (retry !== null) error.retryAfterMs = retry;
        throw error;
      }
      // Bound response memory even for a misbehaving endpoint.
      const reader = response.body && response.body.getReader();
      if (!reader) throw Object.assign(new Error('AI provider response body unavailable'), { code: 'AI_PROVIDER_BODY_UNAVAILABLE' });
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.length;
          if (bytes > 65536) {
            await reader.cancel();
            throw Object.assign(new Error('AI provider response too large'), { code: 'AI_PROVIDER_RESPONSE_TOO_LARGE' });
          }
          text += decoder.decode(part.value, { stream: true });
        }
        text += decoder.decode();
      } finally {
        reader.releaseLock();
      }
      let data;
      try { data = JSON.parse(text); } catch (_) { throw Object.assign(new Error('Invalid AI provider JSON'), { code: 'AI_PROVIDER_INVALID_JSON' }); }
      const message = data && data.choices && data.choices[0] && data.choices[0].message;
      const rawCalls = message && Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (rawCalls.length > 8) throw Object.assign(new Error('Too many AI tool calls'), { code: 'AI_PROVIDER_INVALID_TOOL_CALLS' });
      const toolCalls = rawCalls.map(call => {
        if (!call || !call.function || typeof call.function.name !== 'string' ||
            !/^[a-z][a-z0-9_]{1,63}$/u.test(call.function.name) ||
            typeof call.function.arguments !== 'string' || call.function.arguments.length > 4096) {
          throw Object.assign(new Error('Invalid AI tool call'), { code: 'AI_PROVIDER_INVALID_TOOL_CALLS' });
        }
        let args;
        try { args = JSON.parse(call.function.arguments); } catch (_) {
          throw Object.assign(new Error('Invalid AI tool arguments'), { code: 'AI_PROVIDER_INVALID_TOOL_CALLS' });
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw Object.assign(new Error('Invalid AI tool arguments'), { code: 'AI_PROVIDER_INVALID_TOOL_CALLS' });
        }
        return { name: call.function.name, arguments: args };
      });
      const content = message && message.content;
      if ((typeof content !== 'string' && !(content === null && toolCalls.length > 0)) ||
          (typeof content === 'string' && content.length > 2048)) {
        throw Object.assign(new Error('Invalid AI provider response'), { code: 'AI_PROVIDER_INVALID_RESPONSE' });
      }
      return {
        text: typeof content === 'string' ? content : '',
        toolCalls,
        model: typeof data.model === 'string' ? data.model.slice(0, 128) : request.model,
        usage: data.usage && typeof data.usage === 'object' ? {
          promptTokens: Number.isFinite(data.usage.prompt_tokens) ? data.usage.prompt_tokens : null,
          completionTokens: Number.isFinite(data.usage.completion_tokens) ? data.usage.completion_tokens : null,
          cachedPromptTokens: Number.isFinite(data.usage.prompt_tokens_details && data.usage.prompt_tokens_details.cached_tokens)
            ? data.usage.prompt_tokens_details.cached_tokens : null
        } : null
      };
    }
  };
}

module.exports = { createOpenAICompatibleProvider, retryAfterMs };
