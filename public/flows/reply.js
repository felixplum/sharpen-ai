import { addClarifyingQuestions, createArtifact, createChat } from '../core/model.js';
import { parseGeneratedResponse } from '../core/parsing.js';
import { createReplyMessages } from '../core/prompts.js';
import { requestMistralContent } from '../mistral.js';
import { saveState, store } from '../store.js';
import { clearNotice, setBusy, showNotice } from '../ui/dom.js';
import { render } from '../ui/render.js';

export async function generateInitialArtifact(chatId) {
  const chat = store.state.chats.find(candidate => candidate.id === chatId);
  if (!chat || store.busy) return;
  setBusy(true, 'reply');
  store.errorState = null;
  clearNotice();
  render();
  let created = false;
  let revealThreadId = null;
  try {
    const content = await requestMistralContent(store.settings, createReplyMessages(store.settings, chat.request.text), { json: true });
    const generated = parseGeneratedResponse(content);
    const artifact = addClarifyingQuestions(createArtifact(generated.content), generated.questions);
    const firstQuestion = artifact.threads.find(thread => thread.status === 'open');
    chat.artifact = artifact;
    if (firstQuestion) {
      store.openThreads.add(firstQuestion.id);
      revealThreadId = firstQuestion.id;
    } else {
      showNotice('The reply did not include clarifying questions. Your reply is ready.');
    }
    chat.updatedAt = new Date().toISOString();
    saveState();
    created = true;
  } catch (error) {
    store.errorState = { chatId, message: error instanceof Error ? error.message : 'I couldn’t get a reply. Please try again.' };
    showNotice(store.errorState.message);
  } finally {
    setBusy(false);
    render(created);
    if (revealThreadId) requestAnimationFrame(() => document.querySelector(`.thread-attachment[data-thread-id="${revealThreadId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
}

export async function sendInitialMessage(text) {
  const chat = createChat(text);
  store.state.chats.unshift(chat);
  store.state.activeChatId = chat.id;
  store.errorState = null;
  saveState();
  render(true);
  await generateInitialArtifact(chat.id);
}
