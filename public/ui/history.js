import { artifactVersions } from '../core/model.js';
import { escapeHtml, renderMarkdown } from '../markdown.js';
import { store } from '../store.js';
import { byId } from './dom.js';

export function renderHistory() {
  const chat = store.state.chats.find(candidate => candidate.id === store.historyView?.chatId);
  const content = byId('history-content');
  if (!chat?.artifact || !store.historyView) {
    content.innerHTML = '';
    return;
  }
  const versions = artifactVersions(chat.artifact);
  const index = Math.max(0, Math.min(store.historyView.index ?? versions.length - 1, versions.length - 1));
  store.historyView.index = index;
  const version = versions[index];
  const current = index === versions.length - 1;
  content.innerHTML = `<div class="history-status"><strong>Version ${version.version} of ${versions.at(-1).version}</strong><span>${current ? 'Current version' : 'Earlier version'}</span></div>
    <div class="history-controls">
      <button class="button outline" type="button" data-action="history-previous" ${index === 0 ? 'disabled' : ''}>← Previous</button>
      <button class="button outline" type="button" data-action="history-next" ${current ? 'disabled' : ''}>Next →</button>
      ${current ? '' : '<button class="button quiet" type="button" data-action="history-current">Back to current</button>'}
    </div>
    <p class="history-note">${escapeHtml(version.note || 'Saved version')}</p>
    <div class="history-preview">${renderMarkdown(version.content)}</div>
    <p class="history-footnote">Read-only snapshot. The page always shows the current version.</p>`;
}

export function openHistory(chatId) {
  const chat = store.state.chats.find(candidate => candidate.id === chatId);
  if (!chat?.artifact) return;
  const versions = artifactVersions(chat.artifact);
  store.historyView = { chatId, index: versions.length - 1 };
  renderHistory();
  const dialog = byId('history-dialog');
  if (!dialog.open) dialog.showModal();
}

export function closeHistory() {
  const dialog = byId('history-dialog');
  if (dialog.open) dialog.close();
  store.historyView = null;
}

export function moveHistory(offset) {
  if (!store.historyView) return;
  store.historyView.index = Math.max(0, store.historyView.index + offset);
  renderHistory();
}

export function handleHistoryClose() {
  store.historyView = null;
}
