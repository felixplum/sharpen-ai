let fallbackCounter = 0;

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function defaultId(prefix) {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  fallbackCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackCounter.toString(36)}`;
}

export function cleanText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function normalizeQuestionText(value) {
  return cleanText(value).replace(/\s+/g, ' ').toLowerCase();
}

export function titleFromText(text) {
  const clean = cleanText(text).replace(/\s+/g, ' ');
  return clean.length > 72 ? `${clean.slice(0, 69).trim()}…` : clean || 'New chat';
}

export function conversation(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.filter(message => message && ['user', 'assistant'].includes(message.role) && cleanText(message.text)).slice(-20).map(message => ({
    role: message.role,
    text: cleanText(message.text)
  }));
}
