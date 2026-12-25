import { cleanText, normalizeQuestionText } from './utils.js';

function parseJson(content, errorMessage) {
  if (content && typeof content === 'object') return content;
  const cleaned = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error(errorMessage);
  }
}

export function parseClarifyingQuestions(content) {
  const value = parseJson(content, 'Clarifying question generation returned invalid JSON.');
  if (!Array.isArray(value?.questions)) throw new Error('Clarifying question generation returned an invalid response.');
  const seen = new Set();
  return value.questions.map(raw => ({
    question: cleanText(raw?.question),
    quote: cleanText(raw?.quote) || null,
    impact: Math.min(10, Math.max(1, Math.round(Number(raw?.impact) || 5)))
  })).filter(raw => {
    const key = normalizeQuestionText(raw.question);
    if (!raw.question || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => b.impact - a.impact).slice(0, 10);
}

export function parseGeneratedResponse(content) {
  const value = parseJson(content, 'The model returned invalid JSON for the reply and questions.');
  const reply = cleanText(value?.reply);
  if (!reply || !Array.isArray(value?.questions)) throw new Error('The model response must include a complete reply and a questions list.');
  return { content: reply, questions: parseClarifyingQuestions(value) };
}

export function parseIntent(content) {
  const value = parseJson(content, 'Intent classification returned invalid JSON. Please try again.');
  const intent = cleanText(value?.intent).toLowerCase();
  if (intent !== 'question' && intent !== 'feedback') throw new Error('Intent classification returned an unknown intent. Please try again.');
  return intent;
}
