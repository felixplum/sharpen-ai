import { handleAnnotation, saveClarificationAnswer } from '../flows/annotate.js';
import { sendInitialMessage } from '../flows/reply.js';
import { activeChat, sanitizeSettings, saveSettings, store } from '../store.js';
import { byId, resetComposerHeight, toast } from '../ui/dom.js';
import { hideSelectionPopover } from '../ui/selection.js';

export function fillSettingsForm(candidate = store.settings) {
  byId('settings-model').value = candidate.model;
  byId('settings-temperature').value = String(candidate.temperature);
  byId('settings-reply-prompt').value = candidate.replyPrompt;
  byId('settings-revise-prompt').value = candidate.revisePrompt;
  byId('settings-question-prompt').value = candidate.questionPrompt;
  byId('settings-clarification-prompt').value = candidate.clarificationPrompt;
}

export function handleComposerSubmit(event) {
  event.preventDefault();
  if (store.busy) return;
  const input = byId('composer-input');
  const text = input.value.trim();
  if (!text) return;
  const chat = activeChat();
  if (!chat) {
    input.value = '';
    resetComposerHeight();
    sendInitialMessage(text);
    return;
  }
  if (!chat.artifact) {
    toast('Try again to get the first reply, or start a new chat.');
    return;
  }
  handleAnnotation(text);
}

export function handleSelectionSubmit(event) {
  event.preventDefault();
  if (store.busy || !store.pendingSelection) return;
  const input = byId('selection-input');
  const text = input.value.trim();
  if (!text) return;
  handleAnnotation(text, store.pendingSelection.quote, null, store.pendingSelection.surroundingText);
}

export function handleSettingsSubmit(event) {
  event.preventDefault();
  store.settings = sanitizeSettings({
    ...store.settings,
    model: byId('settings-model').value,
    temperature: Number(byId('settings-temperature').value),
    replyPrompt: byId('settings-reply-prompt').value,
    revisePrompt: byId('settings-revise-prompt').value,
    questionPrompt: byId('settings-question-prompt').value,
    clarificationPrompt: byId('settings-clarification-prompt').value
  });
  saveSettings();
  byId('settings-dialog').close();
  toast('Settings saved in this browser.');
}

export function handleThreadSubmit(event) {
  const form = event.target.closest('.thread-form');
  if (!form) return;
  event.preventDefault();
  if (store.busy) return;
  const chat = activeChat();
  const thread = chat?.artifact?.threads.find(candidate => candidate.id === form.dataset.threadId);
  if (!thread) return;
  const text = new FormData(form).get('message')?.trim();
  if (!text) return;
  if (thread.status === 'open') saveClarificationAnswer(chat, thread, text);
  else handleAnnotation(text, thread.quote, thread.id, thread.surroundingText || '');
}

export function handleKeyDown(event) {
  const target = event.target;
  if (event.key === 'Escape' && store.pendingSelection) {
    hideSelectionPopover();
    return;
  }
  const isComposer = target === byId('composer-input') || target === byId('selection-input') || target.closest?.('.thread-form');
  if (isComposer && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    target.form?.requestSubmit();
  }
}
