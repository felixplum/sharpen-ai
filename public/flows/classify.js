import { INTENT_MODEL } from '../core/constants.js';
import { createIntentMessages } from '../core/prompts.js';
import { parseIntent } from '../core/parsing.js';
import { extractMessageContent, requestMistral } from '../mistral.js';

export async function classifyIntent(currentSettings, text, context = {}) {
  const data = await requestMistral(currentSettings, createIntentMessages(text, context), {
    model: INTENT_MODEL,
    temperature: 1,
    maxTokens: 256,
    reasoningEffort: 'low',
    json: true,
    timeoutMs: Math.min(currentSettings.timeoutMs, 30000)
  });
  return parseIntent(extractMessageContent(data));
}
