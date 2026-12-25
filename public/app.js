import {
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  addFollowup,
  answerQuestion,
  applyEmptyRefinement,
  applySharpenResponse,
  approveEscalation,
  bootstrapAnswer,
  classifyComposer,
  classifyNote,
  computeClosure,
  createChat,
  createClarificationNotes,
  createFollowupContext,
  createFollowupMessages,
  createReplyMessages,
  createReplacementValidationMessages,
  createSharpenContext,
  createSharpenMessages,
  createUserMessage,
  exportChatMarkdown,
  isValidChat,
  markQuestionUnresolved,
  moveFollowup,
  sharpenWithoutNotes,
  skipQuestion
} from './core.js';
import { extractMessageContent, parseJsonContent, requestMistral } from './mistral.js';
import { escapeHtml, renderInlineMarkdown, renderMarkdown, renderMarkdownElement } from './markdown.js';

const STATE_KEY = 'sharpen.chat.v2';
const SETTINGS_KEY = 'sharpen.settings.v2';
const storage = typeof localStorage === 'undefined' ? null : localStorage;

function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, chats: [], activeChatId: null, convergence: {}, lastChanges: null };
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
      activeChatId: chats.some(chat => chat.id === parsed.activeChatId) ? parsed.activeChatId : null,
      convergence: parsed.convergence && typeof parsed.convergence === 'object' ? parsed.convergence : {},
      lastChanges: parsed.lastChanges && typeof parsed.lastChanges === 'object' ? parsed.lastChanges : null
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
    maxTokens: Math.round(numberOr(merged.maxTokens, DEFAULT_SETTINGS.maxTokens, 4000, 16384)),
    timeoutMs: Math.round(numberOr(merged.timeoutMs, DEFAULT_SETTINGS.timeoutMs, 60000, 120000)),
    jsonMode: Boolean(merged.jsonMode),
    replyPrompt: typeof merged.replyPrompt === 'string' && merged.replyPrompt.trim() ? merged.replyPrompt : DEFAULT_SETTINGS.replyPrompt,
    sharpenPrompt: typeof merged.sharpenPrompt === 'string' && merged.sharpenPrompt.trim() ? merged.sharpenPrompt : DEFAULT_SETTINGS.sharpenPrompt,
    questionPrompt: typeof merged.questionPrompt === 'string' && merged.questionPrompt.trim() ? merged.questionPrompt : DEFAULT_SETTINGS.questionPrompt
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

let state = loadState();
let settings = loadSettings();
let selection = { messageId: null, blockIds: new Set() };
let annotationMode = null;
let historyView = null;
let composerOverride = null;
let busy = false;
let busyKind = null;
let dragState = null;
let suppressClick = false;
let suppressClickTimer = null;
let followupDrag = null;
let errorState = null;
let toastTimer = null;

const byId = id => document.getElementById(id);
const activeChat = () => state.chats.find(chat => chat.id === state.activeChatId) || null;

function uid(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
}

function findAnswer(messageId, chat = activeChat()) {
  return chat?.messages.find(message => message.id === messageId && message.role === 'assistant') || null;
}

function latestAnswer(chat = activeChat()) {
  return chat?.messages.slice().reverse().find(message => message.role === 'assistant') || null;
}

function saveState() {
  if (!storage) return;
  try {
    storage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    toast('This browser could not save your chat. Export it before closing the tab.');
  }
}

function saveSettings() {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    toast('Settings could not be saved in this browser.');
  }
}

function replaceAnswer(chat, next) {
  const index = chat.messages.findIndex(message => message.id === next.id);
  if (index === -1) throw new Error('Reply not found.');
  chat.messages[index] = next;
  chat.updatedAt = new Date().toISOString();
}

function convergenceFor(answerId) {
  return state.convergence[answerId] || { emptyStreak: 0 };
}

function toast(message) {
  const element = byId('toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3800);
}

function showNotice(message) {
  byId('notice-region').innerHTML = `<div class="notice"><span>${escapeHtml(message)}</span><button class="icon-button" type="button" data-action="dismiss-notice" aria-label="Dismiss">×</button></div>`;
}

function clearNotice() {
  byId('notice-region').innerHTML = '';
}

function setBusy(value, kind = null) {
  busy = value;
  busyKind = kind;
  byId('composer-submit').disabled = value;
  byId('composer-input').disabled = value;
  document.querySelectorAll('[data-action="sharpen"]').forEach(button => { button.disabled = value; });
  const typing = byId('typing-indicator');
  typing.hidden = !value;
  typing.textContent = kind === 'sharpen' ? 'Sharpening…' : kind === 'followup' ? 'Answering…' : 'Thinking…';
}

function render(scrollToEnd = false) {
  const chat = activeChat();
  byId('empty-state').hidden = Boolean(chat);
  byId('chat-view').hidden = !chat;
  if (chat) {
    byId('chat-title').textContent = chat.title;
    byId('message-list').innerHTML = chat.messages.map(message => message.role === 'user' ? renderUserMessage(message) : renderAnswer(message)).join('');
  } else {
    byId('message-list').innerHTML = '';
  }
  renderChatIndex();
  updateSelectionBar();
  setBusy(busy, busyKind);
  if (historyView && byId('history-dialog').open) renderHistory();
  if (scrollToEnd) requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
}

function renderUserMessage(message) {
  return `<article class="message user-message" data-message-id="${escapeHtml(message.id)}">
    <div class="user-bubble">${escapeHtml(message.text)}</div>
    ${errorState?.userMessageId === message.id ? `<div class="answer-error">I couldn’t get a reply. <button class="button outline" type="button" data-action="retry-reply" data-user-message-id="${escapeHtml(message.id)}">Try again</button></div>` : ''}
  </article>`;
}

function renderAnswer(answer) {
  const pendingCount = answer.notes.filter(note => note.status === 'pending').length;
  const clarificationCount = createClarificationNotes(answer).length;
  const readyCount = pendingCount + clarificationCount;
  const primaryLabel = !pendingCount && clarificationCount ? 'Improve reply' : 'Sharpen reply';
  const annotating = annotationMode === answer.id;
  const sharpenError = errorState?.answerId === answer.id ? errorState.message || 'I couldn’t sharpen this reply.' : '';
  return `<article class="message answer ${annotating ? 'annotation-active' : ''}" data-message-id="${escapeHtml(answer.id)}">
    <div class="answer-blocks">${renderBlocks(answer)}${renderNotes(answer, answer.notes.filter(note => !note.blockIds.length))}</div>
    <div class="answer-questions">${renderQuestions(answer)}</div>
    ${sharpenError ? `<div class="answer-error">${escapeHtml(sharpenError)} Your notes and answers are still here.</div>` : ''}
    ${annotating ? '<p class="annotation-hint">Choose a sentence, or choose a whole list, table, or other element. Scrolling will not select text.</p>' : ''}
    <div class="answer-actions">
      <button class="button primary sharpen-button" type="button" data-action="sharpen" data-message-id="${escapeHtml(answer.id)}"><span aria-hidden="true">✦</span> ${primaryLabel}${readyCount ? ` <span class="note-count">${readyCount}</span>` : ''}</button>
      <button class="button ${annotating ? 'primary' : 'outline'} annotate-button" type="button" data-action="toggle-annotation" data-message-id="${escapeHtml(answer.id)}" aria-pressed="${annotating}">${annotating ? 'Done annotating' : 'Annotate'}</button>
      <button class="button quiet" type="button" data-action="export" data-message-id="${escapeHtml(answer.id)}">Export</button>
      ${answer.versions.length > 1 ? `<button class="button quiet history-button" type="button" data-action="open-history" data-message-id="${escapeHtml(answer.id)}" aria-haspopup="dialog" aria-controls="history-dialog">History <span class="history-count">${answer.versions.length}</span></button>` : ''}
    </div>
  </article>`;
}

function renderBlocks(answer, readOnly = false) {
  const blocks = answer.blocks || [];
  let html = '';
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    if (block.kind === 'sentence') {
      const group = [block];
      let next = index + 1;
      while (next < blocks.length && blocks[next].kind === 'sentence' && blocks[next].group === block.group) {
        group.push(blocks[next]);
        next += 1;
      }
      const ids = group.map(item => item.id);
      html += `<div class="block-group"><p class="prose-group">${group.map(item => renderSelectable(answer, item, { readOnly })).join(' ')}</p>${readOnly ? '' : `${renderBlockMeta(answer, group)}${renderAttached(answer, ids)}`}</div>`;
      index = next;
    } else {
      html += `<div class="block-group">${renderSingleBlock(answer, block, readOnly)}${readOnly ? '' : `${renderBlockMeta(answer, [block])}${renderAttached(answer, [block.id])}`}</div>`;
      index += 1;
    }
  }
  return html;
}

function renderSingleBlock(answer, block, readOnly = false) {
  if (block.kind === 'bullet') return `<div class="bullet-row"><span class="bullet-marker" aria-hidden="true">•</span><div>${renderSelectable(answer, block, { readOnly, tag: 'span', html: renderInlineMarkdown(block.text) })}</div></div>`;
  if (block.kind === 'heading') return renderSelectable(answer, block, { readOnly, tag: 'div', className: 'heading-element', html: renderMarkdownElement(block) });
  return renderSelectable(answer, block, { readOnly, tag: 'div', className: 'markdown-element', html: renderMarkdownElement(block) });
}

function renderSelectable(answer, block, options = {}) {
  const readOnly = options.readOnly === true;
  const selected = !readOnly && selection.messageId === answer.id && selection.blockIds.has(block.id);
  const uncertain = !readOnly && (answer.questions || []).some(question => question.status === 'open' && question.affectedBlockIds.includes(block.id));
  const interactive = !readOnly && annotationMode === answer.id;
  const classes = [readOnly ? 'readonly-text' : 'selectable', options.className || '', selected ? 'selected' : '', uncertain ? 'uncertain' : '', block.status === 'rejected' ? 'removed' : ''].filter(Boolean).join(' ');
  const tag = options.tag || (block.kind === 'sentence' ? 'span' : 'div');
  const content = options.html ?? renderInlineMarkdown(block.text);
  const data = readOnly ? '' : ` data-block-id="${escapeHtml(block.id)}" data-message-id="${escapeHtml(answer.id)}"`;
  const interaction = interactive ? ` tabindex="0" role="button" aria-pressed="${selected}"` : '';
  return `<${tag} class="${classes}"${data}${interaction}>${content}</${tag}>`;
}

function renderBlockMeta(answer, blocks) {
  return blocks.map(block => {
    const removed = answer.removedRegister.find(entry => entry.blockId === block.id);
    const resurfaced = block.resurfacedNotes.length ? `<div class="resurfaced-notes"><p>Earlier note: ${escapeHtml(block.resurfacedNotes.map(note => note.text).join(' · '))}</p>${block.resurfacedNotes.map(note => `<button class="button outline" type="button" data-action="resurface" data-message-id="${escapeHtml(answer.id)}" data-block-id="${escapeHtml(block.id)}" data-note-id="${escapeHtml(note.id)}" data-verdict="positive">Keep</button><button class="button outline" type="button" data-action="resurface" data-message-id="${escapeHtml(answer.id)}" data-block-id="${escapeHtml(block.id)}" data-note-id="${escapeHtml(note.id)}" data-verdict="negative">Remove</button>`).join('')}</div>` : '';
    return `${block.status === 'rejected' && removed ? `<div class="removed-reason">Removed: ${escapeHtml(removed.reason)}</div>` : ''}${resurfaced}`;
  }).join('');
}

function renderAttached(answer, blockIds) {
  const notes = answer.notes.filter(note => note.blockIds.some(blockId => blockIds.includes(blockId)));
  const replies = answer.replies.filter(reply => blockIds.includes(reply.blockId));
  return `${renderNotes(answer, notes)}${replies.length ? `<div class="inline-replies">${replies.map(reply => renderFollowup(answer, reply)).join('')}</div>` : ''}`;
}

function renderNotes(answer, notes) {
  if (!notes.length) return '';
  return `<div class="inline-notes">${notes.map(note => `<span class="inline-note ${escapeHtml(note.status)}"><span>${escapeHtml(note.text)}</span>${note.status === 'pending' ? `<button type="button" data-action="remove-note" data-message-id="${escapeHtml(answer.id)}" data-note-id="${escapeHtml(note.id)}" aria-label="Remove note">×</button>` : ''}</span>`).join('')}</div>`;
}

function renderFollowup(answer, reply) {
  return `<div class="followup-card" draggable="true" data-followup-id="${escapeHtml(reply.id)}" data-message-id="${escapeHtml(answer.id)}">
    <p class="followup-question">${escapeHtml(reply.question)}</p>
    <div class="followup-answer">${renderMarkdown(reply.answer)}</div>
    ${reply.conflicts.map(conflict => `<div class="conflict-note">This conflicts with your note “${escapeHtml(answer.notes.find(note => note.id === conflict.noteId)?.text || 'earlier note')}”: ${escapeHtml(conflict.note)}</div>`).join('')}
    <button class="button quiet" type="button" data-action="fold-followup" data-message-id="${escapeHtml(answer.id)}" data-followup-id="${escapeHtml(reply.id)}">Add to notes</button>
  </div>`;
}

function isClarificationCard(question) {
  return question.kind !== 'check' && question.source !== 'annotation' && !question.metadata?.escalationBlockId && !question.metadata?.undecided;
}

function renderQuestionCard(answer, question) {
  const open = question.status === 'open';
  const clarification = isClarificationCard(question);
  const options = open && Array.isArray(question.options) ? question.options : [];
  const pendingApplication = question.status === 'resolved' && clarification && question.appliedStep == null;
  return `<section id="question-${escapeHtml(answer.id)}-${escapeHtml(question.id)}" class="question-card ${escapeHtml(question.status)}" data-question-id="${escapeHtml(question.id)}" data-message-id="${escapeHtml(answer.id)}">
    <p>${escapeHtml(question.question)}</p>
    ${question.shaky ? '<p class="field-hint">This may be affected by something you removed.</p>' : ''}
    ${question.status === 'resolved' ? `<p class="question-answer"><strong>You:</strong> ${escapeHtml(question.answer)}</p>${pendingApplication ? '<p class="field-hint">Saved as a soft preference for the next revision.</p>' : ''}` : ''}
    ${question.status === 'skipped' ? '<p class="field-hint">Skipped. This will not be used as a preference.</p>' : ''}
    ${question.status === 'unresolved' ? '<p class="field-hint">Still unchecked.</p>' : ''}
    ${open ? `${question.metadata?.escalationBlockId ? `<div class="question-actions"><button class="button outline" type="button" data-action="approve-escalation" data-message-id="${escapeHtml(answer.id)}" data-question-id="${escapeHtml(question.id)}">Allow changes</button></div>` : ''}
      ${options.length ? `<div class="question-options" role="group" aria-label="Suggested answers">${options.map(option => `<button class="button outline question-option" type="button" data-action="answer-question" data-message-id="${escapeHtml(answer.id)}" data-question-id="${escapeHtml(question.id)}" data-answer="${escapeHtml(option)}">${escapeHtml(option)}</button>`).join('')}</div>` : ''}
      <details class="custom-answer" ${options.length ? '' : 'open'}>
        <summary>${options.length ? 'Another answer' : 'Your answer'}</summary>
        <form class="question-form" data-message-id="${escapeHtml(answer.id)}" data-question-id="${escapeHtml(question.id)}">
          <label class="sr-only" for="answer-${escapeHtml(answer.id)}-${escapeHtml(question.id)}">Your answer</label>
          <textarea id="answer-${escapeHtml(answer.id)}-${escapeHtml(question.id)}" name="answer" rows="1" placeholder="Type your answer" required></textarea>
          <button class="button outline" type="submit">Answer</button>
        </form>
      </details>
      ${clarification || question.kind === 'check' ? `<div class="question-actions">${clarification ? `<button class="button quiet" type="button" data-action="skip-question" data-message-id="${escapeHtml(answer.id)}" data-question-id="${escapeHtml(question.id)}">Skip</button>` : ''}${question.kind === 'check' ? `<button class="button quiet" type="button" data-action="unresolved-question" data-message-id="${escapeHtml(answer.id)}" data-question-id="${escapeHtml(question.id)}">Not now</button>` : ''}</div>` : ''}` : ''}
  </section>`;
}

function renderQuestions(answer) {
  if (!answer.questions.length) return '';
  const sorted = answer.questions.slice().sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || (Number(b.impact) || 0) - (Number(a.impact) || 0));
  const open = sorted.filter(question => question.status === 'open');
  const closed = sorted.filter(question => question.status !== 'open');
  const clarifications = open.filter(isClarificationCard);
  const otherOpen = open.filter(question => !isClarificationCard(question));
  const visible = clarifications.slice(0, 3);
  const remaining = clarifications.slice(3);
  return `${otherOpen.map(question => renderQuestionCard(answer, question)).join('')}
    ${visible.length ? `<details class="clarification-panel" open><summary>Help improve this reply (${clarifications.length})</summary><div class="clarification-list"><p class="question-intro">Answer only what would help. Your answers gently guide the next revision.</p>${visible.map(question => renderQuestionCard(answer, question)).join('')}</div></details>` : ''}
    ${remaining.length ? `<details class="question-more"><summary>Show ${remaining.length} more question${remaining.length === 1 ? '' : 's'}</summary><div class="clarification-list">${remaining.map(question => renderQuestionCard(answer, question)).join('')}</div></details>` : ''}
    ${closed.length ? `<details class="question-history"><summary>Previous questions (${closed.length})</summary><div class="clarification-list">${closed.map(question => renderQuestionCard(answer, question)).join('')}</div></details>` : ''}`;
}

function renderHistory() {
  const answer = findAnswer(historyView?.answerId);
  const content = byId('history-content');
  if (!answer || !historyView) {
    content.innerHTML = '';
    return;
  }
  const versions = answer.versions || [];
  if (!versions.length) {
    content.innerHTML = '<p class="empty-note">No earlier versions are saved.</p>';
    return;
  }
  const index = Math.max(0, Math.min(historyView.index ?? versions.length - 1, versions.length - 1));
  historyView.index = index;
  const version = versions[index];
  const current = index === versions.length - 1;
  const preview = { ...answer, ...version, id: answer.id, blocks: version.blocks || [], notes: [], questions: [], replies: [], removedRegister: [] };
  content.innerHTML = `<div class="history-status"><strong>Version ${index + 1} of ${versions.length}</strong><span>${current ? 'Current version' : 'Earlier version'}</span></div>
    <div class="history-controls">
      <button class="button outline" type="button" data-action="history-previous" ${index === 0 ? 'disabled' : ''}>← Previous</button>
      <button class="button outline" type="button" data-action="history-next" ${current ? 'disabled' : ''}>Next →</button>
      ${current ? '' : '<button class="button quiet" type="button" data-action="history-current">Back to current</button>'}
    </div>
    <p class="history-note">${escapeHtml(version.note || 'Saved version')}</p>
    <div class="history-preview">${renderBlocks(preview, true)}</div>
    <p class="history-footnote">Read-only snapshot. The reply in the conversation always shows the current version.</p>`;
}

function openHistory(answerId) {
  const answer = findAnswer(answerId);
  if (!answer) return;
  historyView = { answerId, index: Math.max(0, answer.versions.length - 1) };
  renderHistory();
  const dialog = byId('history-dialog');
  if (!dialog.open) dialog.showModal();
}

function closeHistory() {
  const dialog = byId('history-dialog');
  if (dialog.open) dialog.close();
  historyView = null;
}

function moveHistory(offset) {
  if (!historyView) return;
  historyView.index = Math.max(0, historyView.index + offset);
  renderHistory();
}

function renderChatIndex() {
  byId('chat-index-list').innerHTML = state.chats.length ? state.chats.map(chat => `<div class="chat-index-item ${chat.id === state.activeChatId ? 'active' : ''}">
    <button type="button" data-action="open-chat" data-chat-id="${escapeHtml(chat.id)}">${escapeHtml(chat.title)}<small>${chat.messages.length} messages</small></button>
    <button class="icon-button" type="button" data-action="delete-chat" data-chat-id="${escapeHtml(chat.id)}" aria-label="Delete chat">×</button>
  </div>`).join('') : '<div class="empty-note">No chats yet.</div>';
}

function clearSelection() {
  selection = { messageId: null, blockIds: new Set() };
  annotationMode = null;
  composerOverride = null;
  updateSelectionBar();
}

function updateSelectionBar() {
  if (selection.messageId && selection.messageId !== annotationMode) selection = { messageId: null, blockIds: new Set() };
  const answer = findAnswer(selection.messageId);
  if (answer) {
    const valid = new Set([...selection.blockIds].filter(blockId => answer.blocks.some(block => block.id === blockId)));
    selection.blockIds = valid;
    if (!valid.size) selection.messageId = null;
  } else if (selection.messageId) {
    selection = { messageId: null, blockIds: new Set() };
  }
  const count = annotationMode ? selection.blockIds.size : 0;
  byId('selection-bar').hidden = count === 0;
  byId('selection-count').textContent = `${count} selected`;
  document.querySelectorAll('.selectable').forEach(element => {
    const selected = element.dataset.messageId === selection.messageId && selection.blockIds.has(element.dataset.blockId);
    element.classList.toggle('selected', selected);
    if (element.dataset.messageId === annotationMode) element.setAttribute('aria-pressed', String(selected));
    else element.removeAttribute('aria-pressed');
  });
  updateComposerContext();
}

function currentRoute() {
  return composerOverride?.route || classifyComposer({
    text: byId('composer-input').value,
    hasSelection: selection.blockIds.size > 0,
    hasAnswer: Boolean(latestAnswer())
  });
}

function updateComposerContext() {
  const input = byId('composer-input');
  const context = byId('composer-context');
  const count = selection.blockIds.size;
  let message = '';
  if (composerOverride?.mode === 'remove') {
    message = 'Why should this be removed?';
    input.placeholder = message;
  } else if (composerOverride?.mode === 'edit') {
    message = 'What should change?';
    input.placeholder = message;
  } else if (composerOverride?.route === 'question' || count && currentRoute() === 'question') {
    message = 'Your question will stay attached to the selected text.';
    input.placeholder = 'Ask about the selected text…';
  } else if (count) {
    message = 'Your note will stay next to the selected text.';
    input.placeholder = 'Add a note or ask about the selection…';
  } else {
    input.placeholder = 'Write a message…';
    const answer = latestAnswer();
    const pending = answer?.notes.filter(note => note.status === 'pending').length || 0;
    if (pending) message = `${pending} note${pending === 1 ? '' : 's'} ready. Choose Sharpen reply when you’re ready.`;
  }
  context.textContent = message;
  context.hidden = !message;
}

function addNote(answer, text, blockIds, classification) {
  const parsed = classification || classifyNote(text);
  const note = {
    id: uid('note'),
    blockIds: [...new Set(blockIds)],
    text: text.trim(),
    types: parsed.types,
    verdict: parsed.verdict || null,
    status: 'pending',
    createdStep: answer.step,
    createdAt: new Date().toISOString(),
    appliedStep: null
  };
  if ((note.verdict === 'negative' || note.types.includes('correction')) && !note.blockIds.length) {
    toast('Choose Annotate on the reply, then choose the text this note is about.');
    return false;
  }
  if (note.verdict === 'negative' && note.text.length < 3) {
    toast('Add a short reason for removing this.');
    return false;
  }
  answer.notes.push(note);
  answer.updatedAt = new Date().toISOString();
  state.convergence[answer.id] = { emptyStreak: 0 };
  if (state.lastChanges?.messageId === answer.id) state.lastChanges = null;
  saveState();
  render();
  toast('Note added. Choose Sharpen reply when you’re ready.');
  return true;
}

async function sendChatMessage(text) {
  let chat = activeChat();
  let userMessage;
  if (!chat) {
    chat = createChat(text);
    state.chats.unshift(chat);
    state.activeChatId = chat.id;
    userMessage = chat.messages[0];
  } else {
    userMessage = createUserMessage(text);
    chat.messages.push(userMessage);
    chat.updatedAt = new Date().toISOString();
  }
  clearSelection();
  clearNotice();
  errorState = null;
  saveState();
  render(true);
  await generateReply(chat.id, userMessage.id);
}

export function parseReplyContent(content) {
  try {
    return parseJsonContent(content);
  } catch (error) {
    if (typeof content === 'string' && content.trim() && !/^(?:\{|\[)/.test(content.trim())) return content;
    throw error;
  }
}

async function generateReply(chatId, userMessageId) {
  const chat = state.chats.find(candidate => candidate.id === chatId);
  if (!chat || busy) return;
  setBusy(true, 'reply');
  errorState = null;
  render();
  try {
    const messages = createReplyMessages(settings, chat, userMessageId);
    const data = await requestMistral(settings, messages);
    const answer = bootstrapAnswer(parseReplyContent(extractMessageContent(data)));
    const userIndex = chat.messages.findIndex(message => message.id === userMessageId);
    chat.messages.splice(userIndex + 1, 0, answer);
    chat.updatedAt = new Date().toISOString();
    saveState();
    render(true);
  } catch (error) {
    errorState = { userMessageId };
    showNotice(error instanceof Error ? error.message : 'I couldn’t get a reply. Check your connection and settings, then try again.');
    render();
  } finally {
    setBusy(false);
    render();
  }
}

export async function requestSharpenResult(settings, answer, notes, closure, context) {
  const messages = createSharpenMessages(settings, context);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await requestMistral(settings, messages);
      const result = applySharpenResponse(answer, notes, parseJsonContent(extractMessageContent(data)), closure);
      if (context.replacementRequests.length) {
        const validationData = await requestMistral({ ...settings, temperature: 0, maxTokens: Math.min(settings.maxTokens, 2000) }, createReplacementValidationMessages(answer, context, result));
        const validation = parseJsonContent(extractMessageContent(validationData));
        if (validation.satisfied !== true) {
          const reason = typeof validation.reason === 'string' && validation.reason.trim() ? validation.reason : 'The proposed items did not satisfy the note.';
          throw new Error(`Replacement check failed: ${reason}`);
        }
      }
      return result;
    } catch (error) {
      if (attempt === 1 || !context.replacementRequests.length) throw error;
      const reason = error instanceof Error ? error.message : 'The response was invalid.';
      messages.push({ role: 'user', content: `The previous response did not satisfy the replacement request: ${reason} Return only the JSON object with the requested number of separate new additions. Do not edit or propose the original block again. Each addition must contain the finished content of one new item of the requested kind and satisfy every constraint in the instruction; do not return search instructions, questions, or meta-commentary.` });
    }
  }
}

async function sharpen(answerId) {
  const chat = activeChat();
  const answer = findAnswer(answerId, chat);
  if (!chat || !answer || busy) return;
  clearNotice();
  errorState = null;
  const pendingNotes = answer.notes.filter(note => note.status === 'pending');
  const clarificationNotes = createClarificationNotes(answer);
  const pending = [...pendingNotes, ...clarificationNotes];
  if (!pending.length) {
    const result = sharpenWithoutNotes(answer);
    const streak = convergenceFor(answer.id).emptyStreak + 1;
    state.convergence[answer.id] = { emptyStreak: streak };
    saveState();
    render();
    toast(result.answer === answer ? 'No new notes or answers, so nothing changed.' : 'Nothing changed.');
    return;
  }
  const closure = computeClosure(answer, pending);
  const context = createSharpenContext(answer, pending, closure);
  if (!context.editableBlocks.length && !closure.additionAllowed) {
    const result = applyEmptyRefinement(answer, pending, closure);
    replaceAnswer(chat, result.answer);
    state.convergence[answer.id] = { emptyStreak: closure.blockIds.length === 0 && !closure.additionAllowed ? convergenceFor(answer.id).emptyStreak + 1 : 0 };
    state.lastChanges = { messageId: answer.id, step: result.answer.step };
    saveState();
    render();
    toast(result.changes.length ? 'Reply updated.' : 'Nothing needed to change.');
    return;
  }
  setBusy(true, 'sharpen');
  render();
  try {
    const result = await requestSharpenResult(settings, answer, pending, closure, context);
    replaceAnswer(chat, result.answer);
    state.convergence[answer.id] = { emptyStreak: closure.blockIds.length === 0 && !closure.additionAllowed ? convergenceFor(answer.id).emptyStreak + 1 : 0 };
    state.lastChanges = { messageId: answer.id, step: result.answer.step };
    clearSelection();
    saveState();
    render();
    toast(result.changes.length ? pendingNotes.length ? 'Reply sharpened.' : 'Reply improved with your answers.' : clarificationNotes.length ? 'Your answers were considered; no changes were needed.' : 'Nothing needed to change.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'I couldn’t sharpen this reply.';
    errorState = { answerId: answer.id, message };
    showNotice(`${message} Your notes and answers are still here.`);
    render();
  } finally {
    setBusy(false);
    render();
  }
}

async function askFollowup(answerId, blockId, question) {
  const chat = activeChat();
  const answer = findAnswer(answerId, chat);
  if (!chat || !answer || busy) return;
  setBusy(true, 'followup');
  clearNotice();
  render();
  try {
    const context = createFollowupContext(answer, blockId, question);
    const data = await requestMistral(settings, createFollowupMessages(settings, context));
    const response = parseJsonContent(extractMessageContent(data));
    if (typeof response.answer !== 'string' || !response.answer.trim()) throw new Error('No answer.');
    const conflicts = Array.isArray(response.conflicts) ? response.conflicts.filter(conflict => conflict && typeof conflict.note === 'string') : [];
    replaceAnswer(chat, addFollowup(answer, blockId, question, response.answer, conflicts));
    saveState();
    render();
  } catch (error) {
    showNotice(error instanceof Error ? error.message : 'I couldn’t answer that follow-up. Try again.');
  } finally {
    setBusy(false);
    render();
  }
}

function fillSettingsForm(candidate = settings) {
  byId('settings-model').value = candidate.model;
  byId('settings-temperature').value = String(candidate.temperature);
  byId('settings-max-tokens').value = String(candidate.maxTokens);
  byId('settings-reply-prompt').value = candidate.replyPrompt;
  byId('settings-sharpen-prompt').value = candidate.sharpenPrompt;
  byId('settings-question-prompt').value = candidate.questionPrompt;
}

function handleComposerSubmit(event) {
  event.preventDefault();
  if (busy) return;
  const input = byId('composer-input');
  const text = input.value.trim();
  if (!text) return;
  const route = currentRoute();
  if (route === 'chat') {
    input.value = '';
    composerOverride = null;
    sendChatMessage(text);
    return;
  }
  const answer = selection.messageId ? findAnswer(selection.messageId) : latestAnswer();
  if (!answer) return;
  if (route === 'question') {
    const blockId = [...selection.blockIds][0];
    if (!blockId) return;
    input.value = '';
    composerOverride = null;
    clearSelection();
    askFollowup(answer.id, blockId, text);
    return;
  }
  const blockIds = selection.messageId === answer.id ? [...selection.blockIds] : [];
  let classification;
  if (composerOverride?.mode === 'remove') classification = { types: ['evaluation'], verdict: 'negative' };
  else if (composerOverride?.mode === 'edit') classification = { types: ['correction'], verdict: null };
  else classification = classifyNote(text);
  const added = addNote(answer, text, blockIds, classification);
  if (added) {
    input.value = '';
    composerOverride = null;
    updateComposerContext();
  }
}

function toggleAnnotation(answerId) {
  if (!findAnswer(answerId)) return;
  annotationMode = annotationMode === answerId ? null : answerId;
  selection = { messageId: null, blockIds: new Set() };
  composerOverride = null;
  render();
}

function toggleSelectable(element) {
  const messageId = element.dataset.messageId;
  const blockId = element.dataset.blockId;
  if (annotationMode !== messageId || !blockId) return;
  if (selection.messageId !== messageId) selection = { messageId, blockIds: new Set([blockId]) };
  else if (selection.blockIds.has(blockId)) selection.blockIds.delete(blockId);
  else selection.blockIds.add(blockId);
  composerOverride = null;
  updateSelectionBar();
}

function suppressNextClick() {
  suppressClick = true;
  clearTimeout(suppressClickTimer);
  suppressClickTimer = setTimeout(() => { suppressClick = false; }, 300);
}

function saveQuestionAnswer(answer, questionId, answerText) {
  const chat = activeChat();
  const next = answerQuestion(answer, questionId, answerText);
  replaceAnswer(chat, next);
  state.convergence[answer.id] = { emptyStreak: 0 };
  state.lastChanges = { messageId: answer.id, step: next.step };
  saveState();
  render();
  toast('Answer saved for the next revision.');
}

function handleDocumentClick(event) {
  if (suppressClick) {
    event.preventDefault();
    suppressClick = false;
    clearTimeout(suppressClickTimer);
    return;
  }
  const actionElement = event.target.closest('[data-action]');
  if (actionElement) {
    const action = actionElement.dataset.action;
    if (busy && !['dismiss-notice', 'toggle-chats', 'close-history'].includes(action)) return;
    const chat = activeChat();
    const answer = findAnswer(actionElement.dataset.messageId, chat);
    if (action === 'dismiss-notice') clearNotice();
    else if (action === 'new-chat') {
      state.activeChatId = null;
      errorState = null;
      closeHistory();
      clearSelection();
      saveState();
      render();
      byId('composer-input').focus();
    } else if (action === 'toggle-chats') {
      const index = byId('chat-index');
      index.hidden = !index.hidden;
      document.querySelectorAll('[data-action="toggle-chats"]').forEach(button => button.setAttribute('aria-expanded', String(!index.hidden)));
    } else if (action === 'open-chat') {
      state.activeChatId = actionElement.dataset.chatId;
      errorState = null;
      closeHistory();
      clearSelection();
      saveState();
      render(true);
    } else if (action === 'delete-chat') {
      const target = state.chats.find(candidate => candidate.id === actionElement.dataset.chatId);
      if (target && window.confirm(`Delete “${target.title}”?`)) {
        closeHistory();
        state.chats = state.chats.filter(candidate => candidate.id !== target.id);
        for (const message of target.messages) delete state.convergence[message.id];
        if (state.activeChatId === target.id) state.activeChatId = null;
        if (target.messages.some(message => message.id === state.lastChanges?.messageId)) state.lastChanges = null;
        clearSelection();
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
    } else if (action === 'clear-selection') {
      clearSelection();
      render();
    } else if (action === 'toggle-annotation' && answer) toggleAnnotation(answer.id);
    else if (action === 'quick-note') {
      const preset = actionElement.dataset.preset;
      const targetAnswer = answer || findAnswer(selection.messageId, chat);
      if (preset === 'keep' && targetAnswer) addNote(targetAnswer, 'Keep this', [...selection.blockIds], { types: ['evaluation'], verdict: 'positive' });
      else {
        composerOverride = { route: preset === 'ask' ? 'question' : 'note', mode: preset === 'remove' ? 'remove' : preset === 'edit' ? 'edit' : null };
        updateComposerContext();
        byId('composer-input').focus();
      }
    } else if (action === 'remove-note' && answer) {
      answer.notes = answer.notes.filter(note => note.id !== actionElement.dataset.noteId || note.status !== 'pending');
      saveState();
      render();
    } else if (action === 'sharpen') sharpen(actionElement.dataset.messageId);
    else if (action === 'retry-reply' && chat) generateReply(chat.id, actionElement.dataset.userMessageId);
    else if (action === 'open-history' && answer) openHistory(answer.id);
    else if (action === 'close-history') closeHistory();
    else if (action === 'history-previous') moveHistory(-1);
    else if (action === 'history-next') moveHistory(1);
    else if (action === 'history-current') moveHistory(Number.MAX_SAFE_INTEGER);
    else if (action === 'export' && chat) {
      const blob = new Blob([exportChatMarkdown(chat)], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${chat.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chat'}.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast('Export ready.');
    } else if (action === 'answer-question' && answer) {
      try {
        saveQuestionAnswer(answer, actionElement.dataset.questionId, actionElement.dataset.answer);
      } catch {
        toast('Choose an answer first.');
      }
    } else if (action === 'skip-question' && answer) {
      replaceAnswer(chat, skipQuestion(answer, actionElement.dataset.questionId));
      saveState();
      render();
    } else if (action === 'unresolved-question' && answer) {
      replaceAnswer(chat, markQuestionUnresolved(answer, actionElement.dataset.questionId));
      saveState();
      render();
    } else if (action === 'approve-escalation' && answer) {
      replaceAnswer(chat, approveEscalation(answer, actionElement.dataset.questionId));
      state.convergence[answer.id] = { emptyStreak: 0 };
      saveState();
      render();
      toast('You can sharpen this reply now.');
    } else if (action === 'fold-followup' && answer) {
      const reply = answer.replies.find(candidate => candidate.id === actionElement.dataset.followupId);
      if (reply) addNote(answer, `Add this to the reply: ${reply.answer}`, [reply.blockId], { types: ['correction'], verdict: null });
    } else if (action === 'resurface' && answer) {
      const original = answer.notes.find(note => note.id === actionElement.dataset.noteId);
      const verdict = actionElement.dataset.verdict;
      if (original) addNote(answer, `${verdict === 'positive' ? 'Keep' : 'Remove'} after the rewrite: ${original.text}`, [actionElement.dataset.blockId], { types: ['evaluation'], verdict });
    }
    return;
  }
  const selectable = event.target.closest('.selectable');
  if (selectable) {
    if (annotationMode === selectable.dataset.messageId && event.target.closest('a')) event.preventDefault();
    toggleSelectable(selectable);
  }
}

function handlePointerDown(event) {
  if (event.button !== 0 || event.isPrimary === false) return;
  const selectable = event.target.closest('.selectable');
  if (!selectable || annotationMode !== selectable.dataset.messageId) return;
  dragState = {
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'mouse',
    messageId: selectable.dataset.messageId,
    blockId: selectable.dataset.blockId,
    moved: false,
    selecting: false
  };
}

function handlePointerMove(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
  if (distance < 8) return;
  dragState.moved = true;
  if (dragState.pointerType !== 'mouse') suppressNextClick();
}

function handlePointerOver(event) {
  const question = event.target.closest('.question-card');
  if (question && !dragState) {
    const answer = findAnswer(question.dataset.messageId);
    const data = answer?.questions.find(candidate => candidate.id === question.dataset.questionId);
    if (answer && data) {
      document.querySelectorAll('.selectable').forEach(element => element.classList.toggle('question-highlight', element.dataset.messageId === answer.id && data.affectedBlockIds.includes(element.dataset.blockId)));
    }
  }
  if (!dragState || dragState.pointerType !== 'mouse') return;
  const selectable = event.target.closest('.selectable');
  if (!selectable || selectable.dataset.messageId !== dragState.messageId) return;
  const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
  if (distance < 6 && !dragState.selecting) return;
  if (!dragState.selecting) {
    selection = { messageId: dragState.messageId, blockIds: new Set([dragState.blockId]) };
    dragState.selecting = true;
  }
  dragState.moved = true;
  selection.blockIds.add(selectable.dataset.blockId);
  updateSelectionBar();
}

function handlePointerOut(event) {
  const question = event.target.closest('.question-card');
  if (question && !question.contains(event.relatedTarget)) document.querySelectorAll('.selectable').forEach(element => element.classList.remove('question-highlight'));
}

function handlePointerUp(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
  if (distance >= 8) dragState.moved = true;
  if (dragState.moved || dragState.selecting) suppressNextClick();
  dragState = null;
}

function handlePointerCancel(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  suppressNextClick();
  dragState = null;
}

function handleKeyDown(event) {
  if (event.target === byId('composer-input') && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    byId('composer-form').requestSubmit();
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && event.target.classList.contains('selectable')) {
    event.preventDefault();
    toggleSelectable(event.target);
  }
}

function handleDragStart(event) {
  const card = event.target.closest('.followup-card');
  if (!card) return;
  followupDrag = { followupId: card.dataset.followupId, messageId: card.dataset.messageId };
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', card.dataset.followupId);
}

function handleDragOver(event) {
  if (followupDrag && event.target.closest('.selectable')) event.preventDefault();
}

function handleDrop(event) {
  const selectable = event.target.closest('.selectable');
  const chat = activeChat();
  const answer = followupDrag ? findAnswer(followupDrag.messageId, chat) : null;
  if (!followupDrag || !selectable || !chat || !answer) return;
  event.preventDefault();
  try {
    replaceAnswer(chat, moveFollowup(answer, followupDrag.followupId, selectable.dataset.blockId));
    saveState();
    render();
    toast('Follow-up moved.');
  } catch {
    toast('This follow-up cannot be moved there.');
  }
  followupDrag = null;
}

function init() {
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('pointerdown', handlePointerDown);
  document.addEventListener('pointermove', handlePointerMove);
  document.addEventListener('pointerover', handlePointerOver);
  document.addEventListener('pointerout', handlePointerOut);
  document.addEventListener('pointerup', handlePointerUp);
  document.addEventListener('pointercancel', handlePointerCancel);
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('dragstart', handleDragStart);
  document.addEventListener('dragover', handleDragOver);
  document.addEventListener('drop', handleDrop);
  byId('composer-form').addEventListener('submit', handleComposerSubmit);
  byId('history-dialog').addEventListener('close', () => { historyView = null; });
  byId('composer-input').addEventListener('input', event => {
    if (!event.target.value) composerOverride = null;
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
    updateComposerContext();
  });
  byId('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    settings = sanitizeSettings({
      ...settings,
      model: byId('settings-model').value,
      temperature: Number(byId('settings-temperature').value),
      maxTokens: Number(byId('settings-max-tokens').value),
      replyPrompt: byId('settings-reply-prompt').value,
      sharpenPrompt: byId('settings-sharpen-prompt').value,
      questionPrompt: byId('settings-question-prompt').value
    });
    saveSettings();
    byId('settings-dialog').close();
    toast('Settings saved in this browser.');
  });
  document.addEventListener('submit', event => {
    const form = event.target.closest('.question-form');
    if (!form) return;
    event.preventDefault();
    const chat = activeChat();
    const answer = findAnswer(form.dataset.messageId, chat);
    if (!chat || !answer || busy) return;
    try {
      saveQuestionAnswer(answer, form.dataset.questionId, new FormData(form).get('answer'));
    } catch {
      toast('Write an answer first.');
    }
  });
  render();
}

if (typeof document !== 'undefined') init();
