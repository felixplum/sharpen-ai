import { clarificationContext } from '../core/context.js';
import { addQuestionToThread, answerClarifyingQuestion } from '../core/model.js';
import { createQuestionMessages } from '../core/prompts.js';
import { requestMistralContent } from '../mistral.js';
import { activeChat, saveState, store } from '../store.js';
import { byId, clearNotice, resetComposerHeight, setBusy, showNotice, toast } from '../ui/dom.js';
import { render } from '../ui/render.js';
import { hideSelectionPopover } from '../ui/selection.js';
import { classifyIntent } from './classify.js';
import { applyGeneratedRevision, requestRevision } from './revise.js';

export async function handleAnnotation(text, quote = '', threadId = null, surroundingText = '') {
  const chat = activeChat();
  if (!chat?.artifact || store.busy) return false;
  const thread = threadId ? chat.artifact.threads.find(candidate => candidate.id === threadId) : null;
  if (threadId && !thread) return false;
  const contextText = surroundingText || thread?.surroundingText || '';
  setBusy(true, 'intent');
  store.errorState = null;
  clearNotice();
  render();
  let succeeded = false;
  let revealThreadId = null;
  let revealArtifact = false;
  try {
    const intent = await classifyIntent(store.settings, text, { quote, surroundingText: contextText, messages: thread?.messages });
    if (intent === 'question') {
      setBusy(true, 'question');
      const answer = await requestMistralContent(store.settings, createQuestionMessages(store.settings, {
        request: chat.request.text,
        content: chat.artifact.content,
        quote,
        surroundingText: contextText,
        text,
        messages: thread?.messages,
        clarifications: clarificationContext(chat.artifact)
      }));
      chat.artifact = addQuestionToThread(chat.artifact, { threadId, quote, surroundingText: contextText, question: text, answer });
      const savedThreadId = threadId || chat.artifact.threads.at(-1).id;
      store.openThreads.add(savedThreadId);
      revealThreadId = savedThreadId;
    } else {
      setBusy(true, 'revision');
      const generated = await requestRevision(chat, { threadId, quote, surroundingText: contextText, text, messages: thread?.messages });
      const added = applyGeneratedRevision(chat, generated, { threadId, quote, surroundingText: contextText, text });
      if (added.length) {
        store.openThreads.add(added[0].id);
        revealThreadId = added[0].id;
      }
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
    store.errorState = { chatId: chat.id, message: error instanceof Error ? error.message : 'I couldn’t process that message. Please try again.' };
    showNotice(`${store.errorState.message} Your message is still here.`);
  } finally {
    setBusy(false);
    render();
    if (revealThreadId) {
      requestAnimationFrame(() => document.querySelector(`.thread-attachment[data-thread-id="${revealThreadId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    } else if (revealArtifact) {
      requestAnimationFrame(() => document.querySelector('.artifact-content')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  }
  return succeeded;
}

export function saveClarificationAnswer(chat, thread, text) {
  try {
    chat.artifact = answerClarifyingQuestion(chat.artifact, thread.id, text);
    chat.updatedAt = new Date().toISOString();
    store.openThreads.add(thread.id);
    saveState();
    render();
    toast('Answer saved. Select Regenerate response to apply it.');
  } catch (error) {
    toast(error instanceof Error ? error.message : 'Your answer could not be saved.');
  }
}
