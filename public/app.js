import {
  DEFAULT_SETTINGS,
  INTENT_MODEL,
  SCHEMA_VERSION,
  addClarifyingQuestions,
  addQuestionToThread,
  answerClarifyingQuestion,
  applyRevision,
  artifactVersions,
  clarificationContext,
  createArtifact,
  createChat,
  createClarifyingQuestionMessages,
  createIntentMessages,
  createQuestionMessages,
  createReplyMessages,
  createRevisionMessages,
  exportChatMarkdown,
  isValidChat,
  parseClarifyingQuestions,
  parseIntent,
  questionContext,
  removeThread
} from './core.js';
import { extractMessageContent, requestMistral } from './mistral.js';
import { escapeHtml, renderMarkdown } from './markdown.js';

const STATE_KEY = 'sharpen.chat.v3';
const SETTINGS_KEY = 'sharpen.settings.v3';
const storage = typeof localStorage === 'undefined' ? null : localStorage;
const NOTE_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 2.5h10v8H8l-3.5 3v-3H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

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
    maxTokens: Math.round(numberOr(merged.maxTokens, DEFAULT_SETTINGS.maxTokens, 4000, 16384)),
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

let state = loadState();
let settings = loadSettings();
let busy = false;
let busyKind = null;
let errorState = null;
let historyView = null;
let openThreads = new Set();
let pendingSelection = null;
let dragSelection = null;
let suppressSelectionClick = false;
let selectionClickTimer = null;
let toastTimer = null;

const byId = id => document.getElementById(id);
const activeChat = () => state.chats.find(chat => chat.id === state.activeChatId) || null;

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
  byId('selection-submit').disabled = value;
  byId('selection-input').disabled = value;
  document.querySelectorAll('.thread-form textarea, .thread-form button').forEach(field => { field.disabled = value; });
  const typing = byId('typing-indicator');
  typing.hidden = !value;
  typing.textContent = kind === 'question' ? 'Answering…' : kind === 'revision' ? 'Revising…' : kind === 'clarifications' ? 'Finding useful questions…' : 'Thinking…';
}

function resetComposerHeight() {
  byId('composer-input').style.height = '44px';
}

function resizeComposer(input) {
  input.style.height = '44px';
  if (input.value) input.style.height = `${Math.min(Math.max(input.scrollHeight, 44), 120)}px`;
}

function render(scrollToEnd = false) {
  const chat = activeChat();
  byId('empty-state').hidden = Boolean(chat);
  byId('chat-view').hidden = !chat;
  byId('composer-input').placeholder = chat?.artifact ? 'Ask a question or suggest a change…' : 'Ask anything…';
  if (!byId('composer-input').value) resetComposerHeight();
  if (chat) {
    byId('chat-title').textContent = chat.title;
    byId('message-list').innerHTML = `${renderRequest(chat)}${chat.artifact ? renderArtifact(chat) : renderWaiting(chat)}`;
    placeThreads(chat);
  } else {
    byId('message-list').innerHTML = '';
  }
  renderChatIndex();
  setBusy(busy, busyKind);
  if (historyView && byId('history-dialog').open) renderHistory();
  if (scrollToEnd) requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
}

export function renderRequest(chat) {
  return `<article class="message user-message"><div class="user-bubble">${renderMarkdown(chat.request.text)}</div></article>`;
}

function renderWaiting(chat) {
  if (errorState?.chatId !== chat.id) return '';
  return `<div class="answer-error">${escapeHtml(errorState.message)} <button class="button outline" type="button" data-action="retry-initial">Try again</button></div>`;
}

function renderArtifact(chat) {
  const artifact = chat.artifact;
  const versions = artifactVersions(artifact);
  const error = errorState?.chatId === chat.id ? `<div class="answer-error">${escapeHtml(errorState.message)} Your message is still here.</div>` : '';
  return `<article class="message answer" data-chat-id="${escapeHtml(chat.id)}">
    <div class="general-threads"></div>
    <div class="artifact-content">${renderMarkdown(artifact.content)}</div>
    <div class="orphan-threads"></div>
    ${error}
    <div class="answer-actions">
      <button class="button quiet" type="button" data-action="export">Export</button>
      ${versions.length > 1 ? `<button class="button quiet history-button" type="button" data-action="open-history" aria-haspopup="dialog" aria-controls="history-dialog">History <span class="history-count">${versions.length}</span></button>` : ''}
    </div>
  </article>`;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function topLevelBlock(content, unit) {
  let block = unit;
  while (block?.parentElement && block.parentElement !== content) block = block.parentElement;
  return block?.parentElement === content ? block : null;
}

function orderedSelectionUnits(content, units) {
  const selected = new Set(units);
  const ordered = [...content.querySelectorAll('[data-selection-unit]')].filter(unit => selected.has(unit));
  return ordered.filter((unit, index) => !ordered.some((other, otherIndex) => otherIndex < index && other !== unit && other.contains(unit)));
}

export function selectionContextForUnits(content, units) {
  const ordered = orderedSelectionUnits(content, units);
  const blocks = [];
  for (const unit of ordered) {
    const block = topLevelBlock(content, unit);
    if (block && !blocks.includes(block)) blocks.push(block);
  }
  return {
    quote: ordered.map(unit => normalizeText(unit.textContent)).filter(Boolean).join('\n\n'),
    surroundingText: blocks.map(block => normalizeText(block.textContent)).filter(Boolean).join('\n\n'),
    anchor: ordered.at(-1) || null,
    units: ordered
  };
}

export function shouldStartElementDrag(pointerType, deltaX, deltaY) {
  if (Math.hypot(deltaX, deltaY) < 10) return false;
  if (pointerType === 'mouse') return true;
  return Math.abs(deltaX) > Math.abs(deltaY) * 1.2;
}

function findThreadAnchor(content, quote) {
  const blocks = [...content.children].filter(child => !child.classList.contains('thread-attachment'));
  const full = normalizeText(quote);
  if (!full || !blocks.length) return null;
  const needles = [...new Set([full, full.slice(0, 80), full.slice(0, 40)].filter(Boolean))];
  for (const needle of needles) {
    let start = -1;
    for (let index = 0; index < blocks.length; index += 1) {
      if (normalizeText(blocks[index].textContent).includes(needle)) {
        start = index;
        break;
      }
    }
    if (start < 0) continue;
    if (needle === full) return blocks[start];
    const endNeedle = full.slice(-Math.min(80, full.length));
    for (let index = start; index < blocks.length; index += 1) {
      if (normalizeText(blocks[index].textContent).includes(endNeedle)) return blocks[index];
    }
    return blocks[start];
  }
  return null;
}

function renderThreadMessage(message) {
  const applied = message.intent === 'feedback' && message.appliedVersion ? `<span class="thread-applied">Applied in version ${message.appliedVersion}</span>` : message.intent === 'answer' ? '<span class="thread-applied">Saved for next revision</span>' : '';
  return `<div class="thread-message ${escapeHtml(message.role)}">
    <div class="thread-message-role">${message.role === 'user' ? 'You' : 'Sharpen'}${applied}</div>
    <div class="thread-message-text">${message.role === 'assistant' ? renderMarkdown(message.text) : escapeHtml(message.text)}</div>
  </div>`;
}

function isClarificationThread(thread) {
  return thread.messages.some(message => message.intent === 'clarification');
}

export function splitOpenQuestions(threads) {
  const open = threads.filter(thread => thread.status === 'open' && isClarificationThread(thread)).sort((a, b) =>
    (Number(b.impact) || 0) - (Number(a.impact) || 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
  return { visible: open.slice(0, 3), remaining: open.slice(3) };
}

function renderThreadCard(thread) {
  const openQuestion = thread.status === 'open';
  const clarification = isClarificationThread(thread);
  const heading = openQuestion ? 'Question' : clarification ? 'Clarifying question' : 'Note';
  return `<section class="thread-card">
    <div class="thread-card-heading"><span>${heading}</span><button class="icon-button" type="button" data-action="remove-thread" data-thread-id="${escapeHtml(thread.id)}" aria-label="Delete note">×</button></div>
    ${thread.quote ? `<blockquote class="thread-quote">${escapeHtml(thread.quote)}</blockquote>` : ''}
    <div class="thread-messages">${thread.messages.map(renderThreadMessage).join('')}</div>
    ${clarification && thread.status === 'answered' ? '<p class="field-hint">Your answer will be considered in the next revision.</p>' : ''}
    <form class="thread-form" data-thread-id="${escapeHtml(thread.id)}">
      <textarea name="message" rows="1" aria-label="${openQuestion ? 'Answer' : 'Follow-up'}" placeholder="${openQuestion ? 'Answer this question…' : 'Ask a follow-up or suggest a change…'}" required></textarea>
      <button class="button outline" type="submit">${openQuestion ? 'Answer' : 'Send'}</button>
    </form>
  </section>`;
}

function renderThreadAttachment(thread) {
  const open = openThreads.has(thread.id);
  const openQuestion = thread.status === 'open';
  const label = openQuestion ? 'question' : 'note';
  return `<div class="thread-attachment" data-thread-id="${escapeHtml(thread.id)}">
    <button class="thread-marker ${openQuestion ? 'open-question' : ''}" type="button" data-action="toggle-thread" data-thread-id="${escapeHtml(thread.id)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} ${label}">${openQuestion ? '?' : NOTE_ICON}</button>
    ${open ? renderThreadCard(thread) : ''}
  </div>`;
}

function placeThreads(chat) {
  const content = document.querySelector('.artifact-content');
  if (!content || !chat.artifact) return;
  const general = document.querySelector('.general-threads');
  const orphaned = document.querySelector('.orphan-threads');
  const { remaining } = splitOpenQuestions(chat.artifact.threads);
  const remainingIds = new Set(remaining.map(thread => thread.id));
  for (const thread of chat.artifact.threads) {
    if (remainingIds.has(thread.id)) continue;
    const html = renderThreadAttachment(thread);
    if (!thread.quote) {
      general?.insertAdjacentHTML('beforeend', html);
      continue;
    }
    const anchor = findThreadAnchor(content, thread.quote);
    if (anchor) anchor.insertAdjacentHTML('afterend', html);
    else orphaned?.insertAdjacentHTML('beforeend', html);
  }
  if (remaining.length && general) {
    const details = document.createElement('details');
    details.className = 'question-more';
    details.open = remaining.some(thread => openThreads.has(thread.id));
    details.innerHTML = `<summary>Show ${remaining.length} more question${remaining.length === 1 ? '' : 's'}</summary><div class="question-more-list"></div>`;
    general.appendChild(details);
    const list = details.querySelector('.question-more-list');
    for (const thread of remaining) list.insertAdjacentHTML('beforeend', renderThreadAttachment(thread));
  }
}

function renderChatIndex() {
  byId('chat-index-list').innerHTML = state.chats.length ? state.chats.map(chat => `<div class="chat-index-item ${chat.id === state.activeChatId ? 'active' : ''}">
    <button type="button" data-action="open-chat" data-chat-id="${escapeHtml(chat.id)}">${escapeHtml(chat.title)}<small>${chat.artifact ? `Version ${chat.artifact.version}` : 'No reply yet'}</small></button>
    <button class="icon-button" type="button" data-action="delete-chat" data-chat-id="${escapeHtml(chat.id)}" aria-label="Delete chat">×</button>
  </div>`).join('') : '<div class="empty-note">No chats yet.</div>';
}

function renderHistory() {
  const chat = state.chats.find(candidate => candidate.id === historyView?.chatId);
  const content = byId('history-content');
  if (!chat?.artifact || !historyView) {
    content.innerHTML = '';
    return;
  }
  const versions = artifactVersions(chat.artifact);
  const index = Math.max(0, Math.min(historyView.index ?? versions.length - 1, versions.length - 1));
  historyView.index = index;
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

function openHistory(chatId) {
  const chat = state.chats.find(candidate => candidate.id === chatId);
  if (!chat?.artifact) return;
  const versions = artifactVersions(chat.artifact);
  historyView = { chatId, index: versions.length - 1 };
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

function clearSelectionHighlights() {
  document.querySelectorAll('.selection-drag-active, .selection-active').forEach(element => element.classList.remove('selection-drag-active', 'selection-active'));
}

function hideSelectionPopover() {
  pendingSelection = null;
  const popover = byId('selection-form');
  popover.hidden = true;
  byId('selection-input').value = '';
  byId('selection-quote').textContent = '';
  clearSelectionHighlights();
}

function positionSelectionPopover(rect) {
  const popover = byId('selection-form');
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function repositionSelectionPopover() {
  if (!pendingSelection?.anchor?.isConnected) return;
  const popover = byId('selection-form');
  if (popover.contains(document.activeElement)) return;
  positionSelectionPopover(pendingSelection.anchor.getBoundingClientRect());
}

function openSelectionPopover(selection) {
  if (!selection.quote || !selection.anchor) return;
  pendingSelection = selection;
  clearSelectionHighlights();
  for (const unit of selection.units) unit.classList.add('selection-active');
  byId('selection-quote').textContent = selection.quote.length > 180 ? `${selection.quote.slice(0, 177)}…` : selection.quote;
  const popover = byId('selection-form');
  popover.hidden = false;
  positionSelectionPopover(selection.anchor.getBoundingClientRect());
}

function selectionUnit(target) {
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  const unit = element?.closest('[data-selection-unit]');
  return unit?.closest('.thread-attachment') ? null : unit || null;
}

function clearDragHighlight(content) {
  content.querySelectorAll('.selection-drag-active').forEach(element => element.classList.remove('selection-drag-active'));
}

function addDragUnit(drag, unit) {
  if (!unit || !drag.content.contains(unit)) return;
  for (const existing of [...drag.units]) {
    if (existing === unit || existing.contains(unit)) return;
    if (unit.contains(existing)) drag.units.delete(existing);
  }
  drag.units.add(unit);
}

function updateDragHighlight(drag) {
  clearDragHighlight(drag.content);
  for (const unit of drag.units) unit.classList.add('selection-drag-active');
}

function handleSelectionPointerDown(event) {
  if (busy || event.button !== 0 || event.isPrimary === false) return;
  if (event.target.closest?.('#selection-form, button, a, input, textarea, select, .thread-attachment')) return;
  const content = event.target.closest?.('.artifact-content');
  const unit = selectionUnit(event.target);
  if (!content || !unit || !content.contains(unit)) return;
  dragSelection = {
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'mouse',
    startX: event.clientX,
    startY: event.clientY,
    content,
    units: new Set([unit]),
    active: false
  };
}

function handleSelectionPointerMove(event) {
  if (!dragSelection || event.pointerId !== dragSelection.pointerId) return;
  const deltaX = event.clientX - dragSelection.startX;
  const deltaY = event.clientY - dragSelection.startY;
  if (!dragSelection.active) {
    if (!shouldStartElementDrag(dragSelection.pointerType, deltaX, deltaY)) return;
    dragSelection.active = true;
    dragSelection.content.classList.add('drag-selecting');
    window.getSelection()?.removeAllRanges();
  }
  if (event.cancelable) event.preventDefault();
  addDragUnit(dragSelection, selectionUnit(document.elementFromPoint(event.clientX, event.clientY)));
  updateDragHighlight(dragSelection);
}

function finishSelectionDrag(event, cancelled) {
  if (!dragSelection || event.pointerId !== dragSelection.pointerId) return;
  const drag = dragSelection;
  dragSelection = null;
  drag.content.classList.remove('drag-selecting');
  clearDragHighlight(drag.content);
  if (cancelled || !drag.active) return;
  if (event.cancelable) event.preventDefault();
  const context = selectionContextForUnits(drag.content, [...drag.units]);
  if (!context.quote || !context.anchor) return;
  openSelectionPopover(context);
  suppressSelectionClick = true;
  clearTimeout(selectionClickTimer);
  selectionClickTimer = setTimeout(() => { suppressSelectionClick = false; }, 350);
}

function handleSelectionOutsidePointerDown(event) {
  if (pendingSelection && !event.target.closest?.('#selection-form')) hideSelectionPopover();
}

export async function classifyIntent(currentSettings, text, context = {}) {
  const data = await requestMistral(currentSettings, createIntentMessages(text, context), {
    model: INTENT_MODEL,
    temperature: 0,
    maxTokens: 1024,
    json: true,
    timeoutMs: Math.min(currentSettings.timeoutMs, 30000)
  });
  return parseIntent(extractMessageContent(data));
}

export async function requestClarifyingQuestions(currentSettings, context) {
  const data = await requestMistral(currentSettings, createClarifyingQuestionMessages(currentSettings, context), {
    json: true,
    maxTokens: Math.min(currentSettings.maxTokens, 2000)
  });
  return parseClarifyingQuestions(extractMessageContent(data));
}

async function refreshClarifyingQuestions(chatId) {
  const chat = state.chats.find(candidate => candidate.id === chatId);
  if (!chat?.artifact || busy) return;
  setBusy(true, 'clarifications');
  render();
  const before = new Set(chat.artifact.threads.map(thread => thread.id));
  let revealThreadId = null;
  try {
    const questions = await requestClarifyingQuestions(settings, {
      request: chat.request.text,
      content: chat.artifact.content,
      existingQuestions: questionContext(chat.artifact)
    });
    chat.artifact = addClarifyingQuestions(chat.artifact, questions);
    const added = chat.artifact.threads.filter(thread => !before.has(thread.id));
    if (added.length) {
      openThreads.add(added[0].id);
      revealThreadId = added[0].id;
      chat.updatedAt = new Date().toISOString();
      saveState();
    }
  } catch {
    toast('Reply saved, but clarifying questions could not be generated.');
  } finally {
    setBusy(false);
    render();
    if (revealThreadId) requestAnimationFrame(() => document.querySelector(`.thread-attachment[data-thread-id="${revealThreadId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
}

async function generateInitialArtifact(chatId) {
  const chat = state.chats.find(candidate => candidate.id === chatId);
  if (!chat || busy) return;
  setBusy(true, 'reply');
  errorState = null;
  clearNotice();
  render();
  let created = false;
  try {
    const data = await requestMistral(settings, createReplyMessages(settings, chat.request.text));
    chat.artifact = createArtifact(extractMessageContent(data));
    chat.updatedAt = new Date().toISOString();
    saveState();
    created = true;
  } catch (error) {
    errorState = { chatId, message: error instanceof Error ? error.message : 'I couldn’t get a reply. Please try again.' };
    showNotice(errorState.message);
  } finally {
    setBusy(false);
    render(created);
  }
  if (created) await refreshClarifyingQuestions(chatId);
}

async function sendInitialMessage(text) {
  const chat = createChat(text);
  state.chats.unshift(chat);
  state.activeChatId = chat.id;
  errorState = null;
  saveState();
  render(true);
  await generateInitialArtifact(chat.id);
}

async function handleAnnotation(text, quote = '', threadId = null, surroundingText = '') {
  const chat = activeChat();
  if (!chat?.artifact || busy) return false;
  const thread = threadId ? chat.artifact.threads.find(candidate => candidate.id === threadId) : null;
  if (threadId && !thread) return false;
  const contextText = surroundingText || thread?.surroundingText || '';
  setBusy(true, 'intent');
  errorState = null;
  clearNotice();
  render();
  let succeeded = false;
  let revised = false;
  let revealThreadId = null;
  let revealArtifact = false;
  try {
    const intent = await classifyIntent(settings, text, { quote, surroundingText: contextText, messages: thread?.messages });
    if (intent === 'question') {
      setBusy(true, 'question');
      const data = await requestMistral(settings, createQuestionMessages(settings, {
        request: chat.request.text,
        content: chat.artifact.content,
        quote,
        surroundingText: contextText,
        text,
        messages: thread?.messages,
        clarifications: clarificationContext(chat.artifact)
      }));
      const answer = extractMessageContent(data);
      chat.artifact = addQuestionToThread(chat.artifact, { threadId, quote, surroundingText: contextText, question: text, answer });
      const savedThreadId = threadId || chat.artifact.threads.at(-1).id;
      openThreads.add(savedThreadId);
      revealThreadId = savedThreadId;
    } else {
      setBusy(true, 'revision');
      const data = await requestMistral(settings, createRevisionMessages(settings, {
        request: chat.request.text,
        content: chat.artifact.content,
        quote,
        surroundingText: contextText,
        text,
        messages: thread?.messages,
        clarifications: clarificationContext(chat.artifact)
      }));
      const content = extractMessageContent(data);
      chat.artifact = applyRevision(chat.artifact, content, { threadId, quote, surroundingText: contextText, text });
      revised = true;
      revealArtifact = !quote && !threadId;
    }
    chat.updatedAt = new Date().toISOString();
    saveState();
    succeeded = true;
    if (quote || threadId) {
      hideSelectionPopover();
      window.getSelection()?.removeAllRanges();
    } else {
      byId('composer-input').value = '';
      resetComposerHeight();
    }
  } catch (error) {
    errorState = { chatId: chat.id, message: error instanceof Error ? error.message : 'I couldn’t process that message. Please try again.' };
    showNotice(`${errorState.message} Your message is still here.`);
  } finally {
    setBusy(false);
    render();
    if (revealThreadId) {
      requestAnimationFrame(() => document.querySelector(`.thread-attachment[data-thread-id="${revealThreadId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    } else if (revealArtifact) {
      requestAnimationFrame(() => document.querySelector('.artifact-content')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  }
  if (succeeded && revised) await refreshClarifyingQuestions(chat.id);
  return succeeded;
}

function saveClarificationAnswer(chat, thread, text) {
  try {
    chat.artifact = answerClarifyingQuestion(chat.artifact, thread.id, text);
    chat.updatedAt = new Date().toISOString();
    openThreads.add(thread.id);
    saveState();
    render();
    toast('Answer saved for the next revision.');
  } catch (error) {
    toast(error instanceof Error ? error.message : 'Your answer could not be saved.');
  }
}

function handleComposerSubmit(event) {
  event.preventDefault();
  if (busy) return;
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

function handleSelectionSubmit(event) {
  event.preventDefault();
  if (busy || !pendingSelection) return;
  const input = byId('selection-input');
  const text = input.value.trim();
  if (!text) return;
  handleAnnotation(text, pendingSelection.quote, null, pendingSelection.surroundingText);
}

function fillSettingsForm(candidate = settings) {
  byId('settings-model').value = candidate.model;
  byId('settings-temperature').value = String(candidate.temperature);
  byId('settings-max-tokens').value = String(candidate.maxTokens);
  byId('settings-reply-prompt').value = candidate.replyPrompt;
  byId('settings-revise-prompt').value = candidate.revisePrompt;
  byId('settings-question-prompt').value = candidate.questionPrompt;
  byId('settings-clarification-prompt').value = candidate.clarificationPrompt;
}

function handleDocumentClick(event) {
  if (suppressSelectionClick && !event.target.closest('#selection-form')) {
    event.preventDefault();
    event.stopPropagation();
    suppressSelectionClick = false;
    clearTimeout(selectionClickTimer);
    return;
  }
  const actionElement = event.target.closest('[data-action]');
  if (actionElement) {
    const action = actionElement.dataset.action;
    if (busy && !['dismiss-notice', 'toggle-chats', 'close-history'].includes(action)) return;
    const chat = activeChat();
    if (action === 'dismiss-notice') clearNotice();
    else if (action === 'new-chat') {
      state.activeChatId = null;
      errorState = null;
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
      state.activeChatId = actionElement.dataset.chatId;
      errorState = null;
      closeHistory();
      hideSelectionPopover();
      saveState();
      render(true);
    } else if (action === 'delete-chat') {
      const target = state.chats.find(candidate => candidate.id === actionElement.dataset.chatId);
      if (target && window.confirm(`Delete “${target.title}”?`)) {
        closeHistory();
        state.chats = state.chats.filter(candidate => candidate.id !== target.id);
        if (state.activeChatId === target.id) state.activeChatId = null;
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
    else if (action === 'toggle-thread') {
      const threadId = actionElement.dataset.threadId;
      if (openThreads.has(threadId)) openThreads.delete(threadId);
      else openThreads.add(threadId);
      render();
    } else if (action === 'remove-thread' && chat?.artifact) {
      const threadId = actionElement.dataset.threadId;
      chat.artifact = removeThread(chat.artifact, threadId);
      openThreads.delete(threadId);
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

function handleKeyDown(event) {
  const target = event.target;
  if (event.key === 'Escape' && pendingSelection) {
    hideSelectionPopover();
    return;
  }
  const isComposer = target === byId('composer-input') || target === byId('selection-input') || target.closest?.('.thread-form');
  if (isComposer && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    target.form?.requestSubmit();
  }
}

function init() {
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('pointerdown', handleSelectionOutsidePointerDown, true);
  document.addEventListener('pointerdown', handleSelectionPointerDown);
  document.addEventListener('pointermove', handleSelectionPointerMove, { passive: false });
  document.addEventListener('pointerup', event => finishSelectionDrag(event, false));
  document.addEventListener('pointercancel', event => finishSelectionDrag(event, true));
  document.addEventListener('contextmenu', event => {
    if (event.target.closest('.artifact-content')) hideSelectionPopover();
  });
  document.addEventListener('keydown', handleKeyDown);
  window.addEventListener('scroll', repositionSelectionPopover, { passive: true });
  window.addEventListener('resize', repositionSelectionPopover);
  byId('composer-form').addEventListener('submit', handleComposerSubmit);
  byId('selection-form').addEventListener('submit', handleSelectionSubmit);
  byId('history-dialog').addEventListener('close', () => { historyView = null; });
  byId('composer-input').addEventListener('input', event => resizeComposer(event.target));
  byId('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    settings = sanitizeSettings({
      ...settings,
      model: byId('settings-model').value,
      temperature: Number(byId('settings-temperature').value),
      maxTokens: Number(byId('settings-max-tokens').value),
      replyPrompt: byId('settings-reply-prompt').value,
      revisePrompt: byId('settings-revise-prompt').value,
      questionPrompt: byId('settings-question-prompt').value,
      clarificationPrompt: byId('settings-clarification-prompt').value
    });
    saveSettings();
    byId('settings-dialog').close();
    toast('Settings saved in this browser.');
  });
  document.addEventListener('submit', event => {
    const form = event.target.closest('.thread-form');
    if (!form) return;
    event.preventDefault();
    if (busy) return;
    const chat = activeChat();
    const thread = chat?.artifact?.threads.find(candidate => candidate.id === form.dataset.threadId);
    if (!thread) return;
    const text = new FormData(form).get('message')?.trim();
    if (!text) return;
    if (thread.status === 'open') saveClarificationAnswer(chat, thread, text);
    else handleAnnotation(text, thread.quote, thread.id, thread.surroundingText || '');
  });
  render();
}

if (typeof document !== 'undefined') init();
