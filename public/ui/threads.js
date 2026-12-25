import { normalizeText } from '../core/utils.js';
import { escapeHtml, renderMarkdown } from '../markdown.js';
import { store } from '../store.js';

const NOTE_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 2.5h10v8H8l-3.5 3v-3H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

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

function renderThreadMessage(message, thread) {
  let applied = '';
  if (message.intent === 'feedback' && message.appliedVersion) applied = `<span class="thread-applied">Applied in version ${message.appliedVersion}</span>`;
  else if (message.intent === 'answer') applied = `<span class="thread-applied">${thread.appliedVersion ? `Applied in version ${thread.appliedVersion}` : 'Ready to regenerate'}</span>`;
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

export function renderThreadCard(thread) {
  const openQuestion = thread.status === 'open';
  const clarification = isClarificationThread(thread);
  const pendingAnswer = clarification && thread.status === 'answered' && !thread.appliedVersion;
  const heading = openQuestion ? 'Question' : clarification ? 'Clarifying question' : 'Note';
  return `<section class="thread-card">
    <div class="thread-card-heading"><span>${heading}</span><button class="icon-button" type="button" data-action="remove-thread" data-thread-id="${escapeHtml(thread.id)}" aria-label="Delete note">×</button></div>
    ${thread.quote ? `<blockquote class="thread-quote">${escapeHtml(thread.quote)}</blockquote>` : ''}
    <div class="thread-messages">${thread.messages.map(message => renderThreadMessage(message, thread)).join('')}</div>
    ${clarification && thread.status === 'answered' ? '<button class="button outline thread-regenerate" type="button" data-action="regenerate">Regenerate response</button>' : ''}
    ${clarification && thread.status === 'answered' ? `<p class="field-hint">${pendingAnswer ? 'Your answer will be included when you regenerate.' : `Applied in version ${thread.appliedVersion}. You can regenerate again.`}</p>` : ''}
    <form class="thread-form" data-thread-id="${escapeHtml(thread.id)}">
      <textarea name="message" rows="1" aria-label="${openQuestion ? 'Answer' : 'Follow-up'}" placeholder="${openQuestion ? 'Answer this question…' : 'Ask a follow-up or suggest a change…'}" required></textarea>
      <button class="button outline" type="submit">${openQuestion ? 'Answer' : 'Send'}</button>
    </form>
  </section>`;
}

function renderThreadAttachment(thread) {
  const open = store.openThreads.has(thread.id);
  const openQuestion = thread.status === 'open';
  const label = openQuestion ? 'question' : 'note';
  return `<div class="thread-attachment" data-thread-id="${escapeHtml(thread.id)}">
    <button class="thread-marker ${openQuestion ? 'open-question' : ''}" type="button" data-action="toggle-thread" data-thread-id="${escapeHtml(thread.id)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} ${label}">${openQuestion ? '?' : NOTE_ICON}</button>
    ${open ? renderThreadCard(thread) : ''}
  </div>`;
}

export function placeThreads(chat) {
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
    details.open = remaining.some(thread => store.openThreads.has(thread.id));
    details.innerHTML = `<summary>Show ${remaining.length} more question${remaining.length === 1 ? '' : 's'}</summary><div class="question-more-list"></div>`;
    general.appendChild(details);
    const list = details.querySelector('.question-more-list');
    for (const thread of remaining) list.insertAdjacentHTML('beforeend', renderThreadAttachment(thread));
  }
}
