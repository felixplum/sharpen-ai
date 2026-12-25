import { clarificationContext, hasPendingClarifications, questionContext } from '../core/context.js';
import { addClarifyingQuestions, applyRevision } from '../core/model.js';
import { parseGeneratedResponse } from '../core/parsing.js';
import { createRevisionMessages } from '../core/prompts.js';
import { requestMistralContent } from '../mistral.js';
import { saveState, store } from '../store.js';
import { clearNotice, setBusy, showNotice, toast } from '../ui/dom.js';
import { render } from '../ui/render.js';

export async function requestRevision(chat, feedback) {
  const content = await requestMistralContent(store.settings, createRevisionMessages(store.settings, {
    request: chat.request.text,
    content: chat.artifact.content,
    quote: feedback.quote || '',
    surroundingText: feedback.surroundingText || '',
    text: feedback.text,
    messages: feedback.messages || [],
    clarifications: clarificationContext(chat.artifact),
    existingQuestions: questionContext(chat.artifact)
  }), { json: true });
  return parseGeneratedResponse(content);
}

export function applyGeneratedRevision(chat, generated, feedback) {
  const beforeQuestionIds = new Set(chat.artifact.threads.map(candidate => candidate.id));
  chat.artifact = applyRevision(chat.artifact, generated.content, feedback);
  chat.artifact = addClarifyingQuestions(chat.artifact, generated.questions);
  return chat.artifact.threads.filter(candidate => !beforeQuestionIds.has(candidate.id));
}

export async function regenerateArtifact(chatId) {
  const chat = store.state.chats.find(candidate => candidate.id === chatId);
  if (!chat?.artifact || store.busy) return false;
  const applyingAnswers = hasPendingClarifications(chat.artifact);
  const instruction = applyingAnswers
    ? 'Apply the answered clarifying questions and regenerate the complete reply.'
    : 'Regenerate the complete reply using the current reply and any answered clarifying questions.';
  setBusy(true, 'revision');
  store.errorState = null;
  clearNotice();
  render();
  let succeeded = false;
  let revealThreadId = null;
  try {
    const generated = await requestRevision(chat, { text: instruction });
    const added = applyGeneratedRevision(chat, generated, { text: instruction });
    if (added.length) {
      store.openThreads.add(added[0].id);
      revealThreadId = added[0].id;
    }
    chat.updatedAt = new Date().toISOString();
    saveState();
    succeeded = true;
    toast(applyingAnswers ? 'Reply regenerated with your answers.' : 'Reply regenerated.');
  } catch (error) {
    store.errorState = { chatId, message: error instanceof Error ? error.message : 'I couldn’t regenerate the reply. Please try again.' };
    showNotice(store.errorState.message);
  } finally {
    setBusy(false);
    render();
    if (revealThreadId) requestAnimationFrame(() => document.querySelector(`.thread-attachment[data-thread-id="${revealThreadId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
  return succeeded;
}
