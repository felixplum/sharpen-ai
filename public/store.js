import { DEFAULT_SETTINGS, SCHEMA_VERSION } from './core/constants.js';
import { isValidChat } from './core/validation.js';

const STATE_KEY = 'sharpen.chat.v3';
const SETTINGS_KEY = 'sharpen.settings.v3';
const storage = typeof localStorage === 'undefined' ? null : localStorage;

function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, chats: [], activeChatId: null };
}

function loadState() {
  if (!storage) return emptyState();
  try {
    const parsed = JSON.parse(storage.getItem(STATE_KEY) || 'null');
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.chats)) return emptyState();
    const chats = parsed.chats.filter(isValidChat);
    return {
      schemaVersion: SCHEMA_VERSION,
      chats,
      activeChatId: chats.some(chat => chat.id === parsed.activeChatId) ? parsed.activeChatId : null
    };
  } catch {
    return emptyState();
  }
}

export function sanitizeSettings(candidate) {
  const merged = { ...DEFAULT_SETTINGS, ...(candidate && typeof candidate === 'object' ? candidate : {}) };
  const numberOr = (value, fallback, minimum, maximum) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
  };
  return {
    model: typeof merged.model === 'string' && /^[a-zA-Z0-9._-]{1,120}$/.test(merged.model) ? merged.model : DEFAULT_SETTINGS.model,
    apiRoute: typeof merged.apiRoute === 'string' && /^\/(?!\/)/.test(merged.apiRoute) ? merged.apiRoute : DEFAULT_SETTINGS.apiRoute,
    temperature: numberOr(merged.temperature, DEFAULT_SETTINGS.temperature, 0, 1.5),
    maxTokens: DEFAULT_SETTINGS.maxTokens,
    timeoutMs: Math.round(numberOr(merged.timeoutMs, DEFAULT_SETTINGS.timeoutMs, 60000, 120000)),
    replyPrompt: typeof merged.replyPrompt === 'string' && merged.replyPrompt.trim() ? merged.replyPrompt : DEFAULT_SETTINGS.replyPrompt,
    revisePrompt: typeof merged.revisePrompt === 'string' && merged.revisePrompt.trim() ? merged.revisePrompt : DEFAULT_SETTINGS.revisePrompt,
    questionPrompt: typeof merged.questionPrompt === 'string' && merged.questionPrompt.trim() ? merged.questionPrompt : DEFAULT_SETTINGS.questionPrompt,
    clarificationPrompt: typeof merged.clarificationPrompt === 'string' && merged.clarificationPrompt.trim() ? merged.clarificationPrompt : DEFAULT_SETTINGS.clarificationPrompt
  };
}

function loadSettings() {
  if (!storage) return { ...DEFAULT_SETTINGS };
  try {
    return sanitizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY) || 'null'));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export const store = {
  state: loadState(),
  settings: loadSettings(),
  busy: false,
  busyKind: null,
  errorState: null,
  historyView: null,
  openThreads: new Set(),
  pendingSelection: null,
  notify: null
};

export function activeChat() {
  return store.state.chats.find(chat => chat.id === store.state.activeChatId) || null;
}

export function saveState() {
  if (!storage) return;
  try {
    storage.setItem(STATE_KEY, JSON.stringify(store.state));
  } catch {
    store.notify?.('This browser could not save your chat. Export it before closing the tab.');
  }
}

export function saveSettings() {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(store.settings));
  } catch {
    store.notify?.('Settings could not be saved in this browser.');
  }
}
