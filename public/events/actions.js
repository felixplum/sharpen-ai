import { DEFAULT_SETTINGS } from '../core/constants.js';
import { exportChatMarkdown } from '../core/export.js';
import { removeThread } from '../core/model.js';
import { generateInitialArtifact } from '../flows/reply.js';
import { regenerateArtifact } from '../flows/revise.js';
import { activeChat, saveState, store } from '../store.js';
import { byId, clearNotice, toast } from '../ui/dom.js';
import { closeHistory, moveHistory, openHistory } from '../ui/history.js';
import { render } from '../ui/render.js';
import { hideSelectionPopover, openSelectionPopover, selectionContextForUnits } from '../ui/selection.js';
import { fillSettingsForm } from './forms.js';

export function handleDocumentClick(event) {
  const actionElement = event.target.closest('[data-action]');
  if (actionElement) {
    const action = actionElement.dataset.action;
    if (store.busy && !['dismiss-notice', 'toggle-chats', 'close-history'].includes(action)) return;
    const chat = activeChat();
    if (action === 'dismiss-notice') clearNotice();
    else if (action === 'new-chat') {
      store.state.activeChatId = null;
      store.errorState = null;
      closeHistory();
      hideSelectionPopover();
      saveState();
      render();
      byId('composer-input').focus();
    } else if (action === 'toggle-chats') {
      const index = byId('chat-index');
      index.hidden = !index.hidden;
      document.querySelectorAll('[data-action="toggle-chats"]').forEach(button => button.setAttribute('aria-expanded', String(!index.hidden)));
    } else if (action === 'open-chat') {
      store.state.activeChatId = actionElement.dataset.chatId;
      store.errorState = null;
      closeHistory();
      hideSelectionPopover();
      saveState();
      render(true);
    } else if (action === 'delete-chat') {
      const target = store.state.chats.find(candidate => candidate.id === actionElement.dataset.chatId);
      if (target && window.confirm(`Delete “${target.title}”?`)) {
        closeHistory();
        store.state.chats = store.state.chats.filter(candidate => candidate.id !== target.id);
        if (store.state.activeChatId === target.id) store.state.activeChatId = null;
        hideSelectionPopover();
        saveState();
        render();
      }
    } else if (action === 'open-settings') {
      fillSettingsForm();
      byId('settings-dialog').showModal();
    } else if (action === 'close-settings') byId('settings-dialog').close();
    else if (action === 'reset-settings') {
      fillSettingsForm(DEFAULT_SETTINGS);
      toast('Starting points loaded. Save settings to apply them.');
    } else if (action === 'retry-initial' && chat) generateInitialArtifact(chat.id);
    else if (action === 'regenerate' && chat) regenerateArtifact(chat.id);
    else if (action === 'select-unit') {
      const content = actionElement.closest('.artifact-content');
      const unit = actionElement.parentElement;
      if (content && unit?.dataset.selectionUnit) openSelectionPopover(selectionContextForUnits(content, [unit]));
    } else if (action === 'toggle-thread') {
      const threadId = actionElement.dataset.threadId;
      if (store.openThreads.has(threadId)) store.openThreads.delete(threadId);
      else store.openThreads.add(threadId);
      render();
    } else if (action === 'remove-thread' && chat?.artifact) {
      const threadId = actionElement.dataset.threadId;
      chat.artifact = removeThread(chat.artifact, threadId);
      store.openThreads.delete(threadId);
      chat.updatedAt = new Date().toISOString();
      saveState();
      render();
      toast('Note deleted.');
    } else if (action === 'open-history' && chat) openHistory(chat.id);
    else if (action === 'close-history') closeHistory();
    else if (action === 'history-previous') moveHistory(-1);
    else if (action === 'history-next') moveHistory(1);
    else if (action === 'history-current') moveHistory(Number.MAX_SAFE_INTEGER);
    else if (action === 'export' && chat?.artifact) {
      const blob = new Blob([exportChatMarkdown(chat)], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${chat.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chat'}.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast('Export ready.');
    }
    return;
  }
}
