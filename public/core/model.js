import { SCHEMA_VERSION } from './constants.js';
import { cleanText, clone, defaultId, normalizeQuestionText, titleFromText } from './utils.js';

export function createChat(text, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const request = { id: idFactory('request'), text: cleanText(text), createdAt: now };
  if (!request.text) throw new Error('Write a message first.');
  return {
    schemaVersion: SCHEMA_VERSION,
    id: idFactory('chat'),
    title: titleFromText(request.text),
    createdAt: now,
    updatedAt: now,
    request,
    artifact: null
  };
}

export function createArtifact(content, options = {}) {
  const now = options.now || new Date().toISOString();
  const text = cleanText(content);
  if (!text) throw new Error('The reply came back empty.');
  return {
    content: text,
    version: 1,
    note: cleanText(options.note, 'Initial reply'),
    createdAt: now,
    updatedAt: now,
    history: [],
    threads: []
  };
}

export function artifactVersions(artifact) {
  if (!artifact) return [];
  return [
    ...clone(artifact.history || []),
    { version: artifact.version, content: artifact.content, note: artifact.note, createdAt: artifact.createdAt }
  ];
}

export function applyRevision(artifact, content, feedback, options = {}) {
  if (!artifact || typeof artifact !== 'object') throw new Error('Reply not found.');
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const text = cleanText(content);
  const instruction = cleanText(feedback?.text);
  if (!text) throw new Error('The revised reply came back empty.');
  if (!instruction) throw new Error('Write some feedback first.');
  const after = clone(artifact);
  after.history.push({ version: after.version, content: after.content, note: after.note, createdAt: after.createdAt });
  after.version += 1;
  after.content = text;
  after.note = instruction;
  after.createdAt = now;
  after.updatedAt = now;
  for (const thread of after.threads) {
    if (thread.status === 'answered') thread.appliedVersion = after.version;
  }
  const message = {
    id: idFactory('message'),
    role: 'user',
    text: instruction,
    intent: 'feedback',
    createdAt: now,
    appliedVersion: after.version
  };
  const quote = cleanText(feedback?.quote);
  const surroundingText = cleanText(feedback?.surroundingText);
  if (feedback?.threadId) {
    const thread = after.threads.find(candidate => candidate.id === feedback.threadId);
    if (!thread) throw new Error('Note not found.');
    thread.messages.push(message);
    if (!thread.surroundingText && surroundingText) thread.surroundingText = surroundingText;
    thread.updatedAt = now;
  } else if (quote) {
    after.threads.push({ id: idFactory('thread'), quote, surroundingText, createdAt: now, updatedAt: now, messages: [message] });
  }
  return after;
}

export function addQuestionToThread(artifact, details, options = {}) {
  if (!artifact || typeof artifact !== 'object') throw new Error('Reply not found.');
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const question = cleanText(details?.question);
  const answer = cleanText(details?.answer);
  if (!question) throw new Error('Write a question first.');
  if (!answer) throw new Error('The answer came back empty.');
  const after = clone(artifact);
  after.updatedAt = now;
  const userMessage = { id: idFactory('message'), role: 'user', text: question, intent: 'question', createdAt: now };
  const assistantMessage = { id: idFactory('message'), role: 'assistant', text: answer, createdAt: now };
  const surroundingText = cleanText(details?.surroundingText);
  if (details?.threadId) {
    const thread = after.threads.find(candidate => candidate.id === details.threadId);
    if (!thread) throw new Error('Note not found.');
    thread.messages.push(userMessage, assistantMessage);
    if (!thread.surroundingText && surroundingText) thread.surroundingText = surroundingText;
    thread.updatedAt = now;
    return after;
  }
  after.threads.push({
    id: idFactory('thread'),
    quote: cleanText(details?.quote),
    surroundingText,
    createdAt: now,
    updatedAt: now,
    messages: [userMessage, assistantMessage]
  });
  return after;
}

export function addClarifyingQuestions(artifact, questions, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const after = clone(artifact);
  const existing = new Set(after.threads.flatMap(thread => thread.messages.map(message => normalizeQuestionText(message.text))));
  for (const raw of Array.isArray(questions) ? questions.slice(0, 10) : []) {
    const question = cleanText(raw?.question);
    const key = normalizeQuestionText(question);
    if (!question || existing.has(key)) continue;
    existing.add(key);
    after.threads.push({
      id: idFactory('thread'),
      quote: cleanText(raw?.quote),
      surroundingText: '',
      status: 'open',
      impact: Math.min(10, Math.max(1, Math.round(Number(raw?.impact) || 5))),
      createdAt: now,
      updatedAt: now,
      messages: [{ id: idFactory('message'), role: 'assistant', text: question, intent: 'clarification', createdAt: now }]
    });
  }
  after.updatedAt = now;
  return after;
}

export function answerClarifyingQuestion(artifact, threadId, answerText, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const answer = cleanText(answerText);
  if (!answer) throw new Error('Write an answer first.');
  const after = clone(artifact);
  const thread = after.threads.find(candidate => candidate.id === threadId);
  if (!thread || thread.status !== 'open') throw new Error('Question not found.');
  thread.messages.push({ id: idFactory('message'), role: 'user', text: answer, intent: 'answer', createdAt: now });
  thread.status = 'answered';
  thread.updatedAt = now;
  after.updatedAt = now;
  return after;
}

export function removeThread(artifact, threadId, options = {}) {
  const after = clone(artifact);
  const before = after.threads.length;
  after.threads = after.threads.filter(thread => thread.id !== threadId);
  if (after.threads.length === before) throw new Error('Note not found.');
  after.updatedAt = options.now || new Date().toISOString();
  return after;
}
