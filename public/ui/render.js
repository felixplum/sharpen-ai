import { artifactVersions } from '../core/model.js';
import { escapeHtml, renderMarkdown } from '../markdown.js';
import { activeChat, store } from '../store.js';
import { byId, resetComposerHeight, setBusy } from './dom.js';
import { renderHistory } from './history.js';
import { renderSelectionRails } from './selection.js';
import { placeThreads } from './threads.js';

export function renderRequest(chat) {
  return `<article class="message user-message"><div class="user-bubble">${renderMarkdown(chat.request.text)}</div></article>`;
}

function renderWaiting(chat) {
  if (store.errorState?.chatId !== chat.id) return '';
  return `<div class="answer-error">${escapeHtml(store.errorState.message)} <button class="button outline" type="button" data-action="retry-initial">Try again</button></div>`;
}

export function renderArtifact(chat) {
  const artifact = chat.artifact;
  const versions = artifactVersions(artifact);
  const error = store.errorState?.chatId === chat.id ? `<div class="answer-error">${escapeHtml(store.errorState.message)} Your message is still here.</div>` : '';
  return `<article class="message answer" data-chat-id="${escapeHtml(chat.id)}">
    <div class="general-threads"></div>
    <div class="artifact-content">${renderMarkdown(artifact.content)}</div>
    <div class="orphan-threads"></div>
    ${error}
    <div class="answer-actions">
      <button class="button outline" type="button" data-action="regenerate">Regenerate response</button>
      <button class="button quiet" type="button" data-action="export">Export</button>
      ${versions.length > 1 ? `<button class="button quiet history-button" type="button" data-action="open-history" aria-haspopup="dialog" aria-controls="history-dialog">History <span class="history-count">${versions.length}</span></button>` : ''}
    </div>
  </article>`;
}

function renderChatIndex() {
  byId('chat-index-list').innerHTML = store.state.chats.length ? store.state.chats.map(chat => `<div class="chat-index-item ${chat.id === store.state.activeChatId ? 'active' : ''}">
    <button type="button" data-action="open-chat" data-chat-id="${escapeHtml(chat.id)}">${escapeHtml(chat.title)}<small>${chat.artifact ? `Version ${chat.artifact.version}` : 'No reply yet'}</small></button>
    <button class="icon-button" type="button" data-action="delete-chat" data-chat-id="${escapeHtml(chat.id)}" aria-label="Delete chat">×</button>
  </div>`).join('') : '<div class="empty-note">No chats yet.</div>';
}

export function render(scrollToEnd = false) {
  const chat = activeChat();
  byId('empty-state').hidden = Boolean(chat);
  byId('chat-view').hidden = !chat;
  byId('composer-input').placeholder = chat?.artifact ? 'Ask a question or suggest a change…' : 'Ask anything…';
  if (!byId('composer-input').value) resetComposerHeight();
  if (chat) {
    byId('chat-title').textContent = chat.title;
    byId('message-list').innerHTML = `${renderRequest(chat)}${chat.artifact ? renderArtifact(chat) : renderWaiting(chat)}`;
    placeThreads(chat);
    renderSelectionRails(document.querySelector('.artifact-content'));
  } else {
    byId('message-list').innerHTML = '';
  }
  renderChatIndex();
  setBusy(store.busy, store.busyKind);
  if (store.historyView && byId('history-dialog').open) renderHistory();
  if (scrollToEnd) requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
}
