import { escapeHtml } from '../markdown.js';
import { store } from '../store.js';

export const byId = id => document.getElementById(id);

let toastTimer = null;

export function toast(message) {
  const element = byId('toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3800);
}

export function showNotice(message) {
  byId('notice-region').innerHTML = `<div class="notice"><span>${escapeHtml(message)}</span><button class="icon-button" type="button" data-action="dismiss-notice" aria-label="Dismiss">×</button></div>`;
}

export function clearNotice() {
  byId('notice-region').innerHTML = '';
}

export function setBusy(value, kind = null) {
  store.busy = value;
  store.busyKind = kind;
  byId('composer-submit').disabled = value;
  byId('composer-input').disabled = value;
  byId('selection-submit').disabled = value;
  byId('selection-input').disabled = value;
  document.querySelectorAll('.thread-form textarea, .thread-form button').forEach(field => { field.disabled = value; });
  document.querySelectorAll('.selection-rail').forEach(button => { button.disabled = value; });
  const typing = byId('typing-indicator');
  typing.hidden = !value;
  typing.textContent = kind === 'question' ? 'Answering…' : kind === 'revision' ? 'Revising…' : 'Thinking…';
}

export function resetComposerHeight() {
  byId('composer-input').style.height = '44px';
}

export function resizeComposer(input) {
  input.style.height = '44px';
  if (input.value) input.style.height = `${Math.min(Math.max(input.scrollHeight, 44), 120)}px`;
}
