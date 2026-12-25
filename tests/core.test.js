import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  INTENT_MODEL,
  SCHEMA_VERSION,
  addQuestionToThread,
  applyRevision,
  artifactVersions,
  createArtifact,
  createChat,
  createIntentMessages,
  createQuestionMessages,
  createReplyMessages,
  createRevisionMessages,
  exportChatMarkdown,
  isValidChat,
  parseIntent,
  removeThread
} from '../public/core.js';

const NOW = '2026-12-24T12:00:00.000Z';

function options() {
  let counter = 0;
  return { idFactory: prefix => `${prefix}-${++counter}`, now: NOW };
}

function fixture() {
  const chat = createChat('Explain photosynthesis', options());
  chat.artifact = createArtifact('Light becomes chemical energy.\n\n- It happens in chloroplasts.', options());
  return chat;
}

test('a chat starts with one request and no reply', () => {
  const chat = createChat('  Explain photosynthesis  ', options());
  assert.equal(chat.schemaVersion, SCHEMA_VERSION);
  assert.equal(chat.request.text, 'Explain photosynthesis');
  assert.equal(chat.title, 'Explain photosynthesis');
  assert.equal(chat.artifact, null);
  assert.throws(() => createChat('   ', options()), /Write a message/);
});

test('a new reply starts at version one with empty history and threads', () => {
  const artifact = createArtifact('  A complete reply.  ', options());
  assert.equal(artifact.content, 'A complete reply.');
  assert.equal(artifact.version, 1);
  assert.equal(artifact.note, 'Initial reply');
  assert.deepEqual(artifact.history, []);
  assert.deepEqual(artifact.threads, []);
  assert.throws(() => createArtifact(' ', options()), /empty/);
});

test('selection feedback replaces the current reply and preserves the previous version', () => {
  const original = createArtifact('Original text', options());
  const revised = applyRevision(original, 'Revised text', { quote: 'Original', text: 'Make it shorter' }, options());
  assert.equal(original.content, 'Original text');
  assert.equal(original.version, 1);
  assert.equal(revised.content, 'Revised text');
  assert.equal(revised.version, 2);
  assert.equal(revised.note, 'Make it shorter');
  assert.deepEqual(revised.history[0], { version: 1, content: 'Original text', note: 'Initial reply', createdAt: NOW });
  assert.equal(revised.threads.length, 1);
  assert.equal(revised.threads[0].quote, 'Original');
  assert.equal(revised.threads[0].messages[0].intent, 'feedback');
  assert.equal(revised.threads[0].messages[0].appliedVersion, 2);
  assert.deepEqual(artifactVersions(revised).map(version => version.content), ['Original text', 'Revised text']);
});

test('general feedback revises in place without creating a note or inline history', () => {
  const original = createArtifact('Original text', options());
  const revised = applyRevision(original, 'New text', { quote: '', text: 'Use a friendlier tone' }, options());
  assert.equal(revised.version, 2);
  assert.equal(revised.threads.length, 0);
  assert.equal(revised.history.length, 1);
  assert.equal(artifactVersions(revised).length, 2);
});

test('feedback inside an existing note appends to that thread', () => {
  const original = createArtifact('Original text', options());
  const questioned = addQuestionToThread(original, { quote: 'Original', question: 'Why?', answer: 'Because.' }, options());
  const threadId = questioned.threads[0].id;
  const revised = applyRevision(questioned, 'Revised text', { threadId, quote: 'Original', text: 'Make it clearer' }, options());
  assert.equal(revised.threads.length, 1);
  assert.equal(revised.threads[0].messages.length, 3);
  assert.equal(revised.threads[0].messages.at(-1).intent, 'feedback');
  assert.equal(revised.threads[0].messages.at(-1).appliedVersion, 2);
});

test('questions add a toggleable thread without changing the reply', () => {
  const original = createArtifact('Original text', options());
  const answered = addQuestionToThread(original, { quote: 'Original', question: 'What does this mean?', answer: 'A plain answer.' }, options());
  assert.equal(answered.content, original.content);
  assert.equal(answered.version, original.version);
  assert.deepEqual(answered.history, original.history);
  assert.equal(answered.threads.length, 1);
  assert.deepEqual(answered.threads[0].messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(answered.threads[0].messages[0].intent, 'question');
  assert.equal(answered.threads[0].messages[1].text, 'A plain answer.');
});

test('question follow-ups stay in the same thread', () => {
  const original = createArtifact('Original text', options());
  const answered = addQuestionToThread(original, { quote: '', question: 'First question?', answer: 'First answer.' }, options());
  const threadId = answered.threads[0].id;
  const followedUp = addQuestionToThread(answered, { threadId, question: 'Second question?', answer: 'Second answer.' }, options());
  assert.equal(followedUp.threads.length, 1);
  assert.equal(followedUp.threads[0].messages.length, 4);
  assert.equal(followedUp.threads[0].messages.at(-1).text, 'Second answer.');
  assert.equal(followedUp.content, original.content);
});

test('a note can be deleted without touching the reply', () => {
  const original = createArtifact('Original text', options());
  const answered = addQuestionToThread(original, { quote: '', question: 'Question?', answer: 'Answer.' }, options());
  const removed = removeThread(answered, answered.threads[0].id, options());
  assert.equal(removed.threads.length, 0);
  assert.equal(removed.content, original.content);
  assert.throws(() => removeThread(removed, 'missing', options()), /Note not found/);
});

test('initial reply messages request complete Markdown for the original request', () => {
  const messages = createReplyMessages(DEFAULT_SETTINGS, 'Explain this');
  assert.match(messages[0].content, /complete reply in Markdown/);
  assert.deepEqual(JSON.parse(messages[1].content), { request: 'Explain this' });
});

test('revision messages include the current reply, focus, feedback, and thread context', () => {
  const messages = createRevisionMessages(DEFAULT_SETTINGS, {
    request: 'Original request',
    content: 'Current reply',
    quote: 'Selected passage',
    text: 'Make this shorter',
    messages: [{ role: 'user', text: 'Earlier question', intent: 'question' }, { role: 'assistant', text: 'Earlier answer' }]
  });
  assert.match(messages[0].content, /Stay as close as possible/);
  assert.match(messages[0].content, /not a diff/);
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.originalRequest, 'Original request');
  assert.equal(payload.currentReply, 'Current reply');
  assert.equal(payload.selectedText, 'Selected passage');
  assert.equal(payload.feedback, 'Make this shorter');
  assert.equal(payload.conversation.length, 2);
});

test('question messages answer without requesting a rewrite', () => {
  const messages = createQuestionMessages(DEFAULT_SETTINGS, {
    request: 'Original request',
    content: 'Current reply',
    quote: '',
    text: 'Why is this true?',
    messages: []
  });
  assert.match(messages[0].content, /Do not return the current reply or a revised version/);
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.selectedText, null);
  assert.equal(payload.question, 'Why is this true?');
});

test('intent classification is delegated to Mistral 5 Nano with change requests phrased as questions covered', () => {
  assert.equal(INTENT_MODEL, 'mistral-5-nano');
  const messages = createIntentMessages('Could you shorten this?', { quote: 'A long passage', messages: [] });
  assert.match(messages[0].content, /change requests phrased as questions/);
  assert.match(messages[0].content, /do not answer the user’s message/);
  assert.match(messages[0].content, /\{"intent":"question"\}/);
  assert.match(messages[0].content, /\{"intent":"feedback"\}/);
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.message, 'Could you shorten this?');
  assert.equal(payload.selectedText, 'A long passage');
});

test('intent parsing accepts only structured question or feedback results', () => {
  assert.equal(parseIntent('{"intent":"question"}'), 'question');
  assert.equal(parseIntent('```json\n{"intent":"feedback"}\n```'), 'feedback');
  assert.equal(parseIntent({ intent: 'QUESTION' }), 'question');
  assert.throws(() => parseIntent('?'), /invalid JSON/);
  assert.throws(() => parseIntent('{"intent":"other"}'), /unknown intent/);
  assert.throws(() => parseIntent('{"answer":"feedback"}'), /unknown intent/);
});

test('export contains the current reply and notes but not superseded versions', () => {
  const chat = fixture();
  chat.artifact = applyRevision(chat.artifact, 'NEW_VERSION_MARKER', { quote: '', text: 'Replace everything' }, options());
  chat.artifact = addQuestionToThread(chat.artifact, { quote: '', question: 'Why?', answer: 'Because.' }, options());
  const exported = exportChatMarkdown(chat);
  assert.match(exported, /NEW_VERSION_MARKER/);
  assert.doesNotMatch(exported, /Light becomes chemical energy/);
  assert.match(exported, /Why\?/);
  assert.match(exported, /Because\./);
});

test('saved chat validation accepts the new model and rejects the old schema', () => {
  const chat = fixture();
  assert.equal(isValidChat(chat), true);
  assert.equal(isValidChat({ ...chat, artifact: null }), true);
  assert.equal(isValidChat({ ...chat, schemaVersion: 2 }), false);
  assert.equal(isValidChat({ ...chat, artifact: { ...chat.artifact, threads: [{ id: 'bad' }] } }), false);
});
