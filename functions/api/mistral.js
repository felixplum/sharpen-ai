const DEFAULT_API_URL = 'https://api.mistral.ai/v1/chat/completions';
const LARGE_4_MODELS = new Set(['mistral-large', 'mistral-large-4', 'mistral-large-4-0', 'mistral-large-latest']);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function validatePayload(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid JSON body.');
  if (typeof payload.model !== 'string' || !/^[a-zA-Z0-9._-]{1,120}$/.test(payload.model)) {
    throw new Error('Invalid model name.');
  }
  if (!Number.isFinite(payload.temperature) || payload.temperature < 0 || payload.temperature > 1.5) {
    throw new Error('Temperature must be between 0 and 1.5.');
  }
  if (!Number.isInteger(payload.maxTokens) || payload.maxTokens < 1 || payload.maxTokens > 16384) {
    throw new Error('maxTokens must be an integer between 1 and 16384.');
  }
  if (!Array.isArray(payload.messages) || payload.messages.length < 1 || payload.messages.length > 40) {
    throw new Error('Messages must contain between 1 and 40 entries.');
  }
  for (const message of payload.messages) {
    if (!message || !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 60000) {
      throw new Error('Each message needs a valid role and 1–60000 characters of content.');
    }
  }
  return {
    model: payload.model,
    temperature: payload.temperature,
    max_tokens: payload.maxTokens,
    messages: payload.messages.map(message => ({ role: message.role, content: message.content })),
    ...(payload.json ? { response_format: { type: 'json_object' } } : {}),
    ...(LARGE_4_MODELS.has(payload.model) ? { reasoning_effort: 'low' } : {})
  };
}

export async function onRequestPost(context) {
  if (!context.env.MISTRAL_API_KEY) {
    return json({ error: 'MISTRAL_API_KEY is not configured for this Worker.' }, 500);
  }
  let payload;
  try {
    payload = validatePayload(await context.request.json());
  } catch (error) {
    return json({ error: error.message }, 400);
  }
  const controller = new AbortController();
  const configuredTimeout = Number(context.env.MISTRAL_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(configuredTimeout) ? Math.min(120000, Math.max(1000, configuredTimeout)) : 60000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const upstream = await fetch(context.env.MISTRAL_API_URL || DEFAULT_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${context.env.MISTRAL_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const detail = typeof data.message === 'string' ? data.message : `HTTP ${upstream.status}`;
      return json({ error: `Mistral API error: ${detail}${payload.response_format ? '. If the model rejects JSON mode, disable it in Settings.' : ''}` }, upstream.status);
    }
    return json(data);
  } catch (error) {
    if (error.name === 'AbortError') return json({ error: 'Mistral API request timed out.' }, 504);
    return json({ error: 'Unable to reach the Mistral API.' }, 502);
  } finally {
    clearTimeout(timeout);
  }
}

export async function onRequestGet() {
  return json({ error: 'Use POST for Mistral requests.' }, 405);
}
