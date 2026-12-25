export async function requestMistral(settings, messages, options = {}) {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? settings.timeoutMs;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const externalSignal = options.signal;
  const abort = () => controller.abort();
  externalSignal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(settings.apiRoute, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: options.model ?? settings.model,
        temperature: options.temperature ?? settings.temperature,
        maxTokens: options.maxTokens ?? settings.maxTokens,
        json: options.json ?? false,
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        messages
      }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Mistral request failed with HTTP ${response.status}.`);
    return data;
  } catch (error) {
    if (timedOut || (controller.signal.aborted && !externalSignal?.aborted)) {
      throw new Error(`Mistral request timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
    }
    if (error.name === 'AbortError' || externalSignal?.aborted) throw new Error('Mistral request was cancelled.');
    if (error instanceof TypeError) throw new Error('Could not reach the Mistral service. Check your connection and try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abort);
  }
}

export async function requestMistralContent(settings, messages, options = {}) {
  const maximumMaxTokens = options.maxTokenCap ?? 16384;
  let maxTokens = options.maxTokens ?? settings.maxTokens;
  while (true) {
    const data = await requestMistral(settings, messages, { ...options, maxTokens });
    const truncated = data?.choices?.[0]?.finish_reason === 'length';
    if (truncated && maxTokens < maximumMaxTokens) {
      maxTokens = Math.min(maximumMaxTokens, Math.max(maxTokens + 1, maxTokens * 2));
      continue;
    }
    if (truncated) throw new Error('The response exceeded the automatic length limit. Please try again.');
    return extractMessageContent(data);
  }
}

export function extractMessageContent(data) {
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new Error('The reply ran out of room before it finished.');
  }
  const content = choice?.message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
      : '';
  if (!text.trim()) throw new Error('The reply came back empty. Please try again.');
  return text;
}

export function parseJsonContent(content) {
  if (content && typeof content === 'object') return content;
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error('Mistral returned invalid JSON. Check the model and prompts.');
  }
}
