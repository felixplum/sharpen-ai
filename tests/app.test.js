import test from 'node:test';
import assert from 'node:assert/strict';
import { requestSharpenResult } from '../public/app.js';
import {
  DEFAULT_SETTINGS,
  answerQuestion,
  bootstrapAnswer,
  classifyNote,
  computeClosure,
  createClarificationNotes,
  createSharpenContext
} from '../public/core.js';

const TEXT = 'This explanation is bad!';

function fixture() {
  let counter = 0;
  const options = { idFactory: prefix => `${prefix}-${++counter}`, now: '2026-12-24T12:00:00.000Z' };
  const answer = bootstrapAnswer({
    blocks: [{ kind: 'sentence', group: 0, text: 'An unclear explanation.', confidence: 0.8, dependencies: ['explanation'] }],
    questions: []
  }, options);
  const classification = classifyNote(TEXT);
  const note = {
    id: 'note-critique',
    blockIds: [answer.blocks[0].id],
    text: TEXT,
    types: classification.types,
    verdict: classification.verdict,
    status: 'pending',
    createdStep: 0,
    createdAt: options.now,
    appliedStep: null
  };
  answer.notes.push(note);
  const closure = computeClosure(answer, [note]);
  const context = createSharpenContext(answer, [note], closure);
  return { answer, note, closure, context };
}

function addition(noteId, text) {
  return { noteId, reason: 'A new item addresses the critique.', text, kind: 'sentence', group: 0, confidence: 0.9, dependencies: [] };
}

function rewrite(note, blockId) {
  return { blockId, noteId: note.id, reason: 'Incorrectly rewriting the original.', text: 'A rewrite of the original item.' };
}

function upstream(payload) {
  return new Response(JSON.stringify({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }]
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function settings() {
  return { ...DEFAULT_SETTINGS, apiRoute: '/api/mistral', timeoutMs: 1000 };
}

test('a bad generic replacement response is retried once with the constraints restated', async () => {
  const { answer, note, closure, context } = fixture();
  const originalFetch = globalThis.fetch;
  const requests = [];
  const payloads = [
    { edits: [], additions: [addition(note.id, TEXT)] },
    { edits: [], additions: [addition(note.id, 'A completely new explanation.')] },
    { satisfied: true, reason: 'The new item satisfies the note.' }
  ];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return upstream(payloads[requests.length - 1]);
  };
  try {
    const result = await requestSharpenResult(settings(), answer, [note], closure, context);
    assert.equal(requests.length, 3);
    assert.match(requests[1].messages.at(-1).content, /previous response did not satisfy/);
    assert.equal(requests[2].maxTokens, 2000);
    assert.equal(requests[2].temperature, 0);
    assert.match(requests[2].messages[0].content, /strict validator/);
    assert.equal(result.answer.blocks[0].status, 'rejected');
    assert.equal(result.answer.blocks.length, 2);
    assert.equal(result.answer.blocks[1].text, 'A completely new explanation.');
    assert.equal(result.answer.notes[0].status, 'applied');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the generic validator rejects meta-commentary and triggers a fresh replacement', async () => {
  const { answer, note, closure, context } = fixture();
  const originalFetch = globalThis.fetch;
  const requests = [];
  const payloads = [
    { edits: [], additions: [addition(note.id, 'The explanation has a significant drawback.')] },
    { satisfied: false, reason: 'Meta-commentary is not a new item.' },
    { edits: [], additions: [addition(note.id, 'A completely new explanation.')] },
    { satisfied: true, reason: 'The new item satisfies the note.' }
  ];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return upstream(payloads[requests.length - 1]);
  };
  try {
    const result = await requestSharpenResult(settings(), answer, [note], closure, context);
    assert.equal(requests.length, 4);
    assert.match(requests[2].messages.at(-1).content, /Replacement check failed: Meta-commentary/);
    assert.equal(result.answer.blocks[1].text, 'A completely new explanation.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a rejected semantic validation never commits the proposed replacement', async () => {
  const { answer, note, closure, context } = fixture();
  const before = JSON.stringify(answer);
  const originalFetch = globalThis.fetch;
  const payloads = [
    { edits: [], additions: [addition(note.id, 'A proposed replacement.')] },
    { satisfied: false, reason: 'The constraint is not satisfied.' },
    { edits: [], additions: [addition(note.id, 'Another proposed replacement.')] },
    { satisfied: false, reason: 'The constraint is still not satisfied.' }
  ];
  let calls = 0;
  globalThis.fetch = async () => upstream(payloads[calls++]);
  try {
    await assert.rejects(requestSharpenResult(settings(), answer, [note], closure, context), /Replacement check failed/);
    assert.equal(calls, 4);
    assert.equal(JSON.stringify(answer), before);
    assert.equal(answer.notes[0].status, 'pending');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a second bad generic replacement leaves the original answer and note untouched', async () => {
  const { answer, note, closure, context } = fixture();
  const before = JSON.stringify(answer);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return upstream({ edits: [rewrite(note, answer.blocks[0].id)], additions: [] });
  };
  try {
    await assert.rejects(requestSharpenResult(settings(), answer, [note], closure, context), /No completely new replacement/);
    assert.equal(calls, 2);
    assert.equal(JSON.stringify(answer), before);
    assert.equal(answer.notes[0].status, 'pending');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a clarification-only revision sends soft constraints without replacement validation', async () => {
  let counter = 0;
  const options = { idFactory: prefix => `${prefix}-${++counter}`, now: '2026-12-24T12:00:00.000Z' };
  const initial = bootstrapAnswer({
    blocks: [{ kind: 'sentence', group: 0, text: 'A starting answer.', confidence: 0.8, dependencies: [] }],
    questions: [{ blockIndex: 0, question: 'Which depth?', affectedBlockIndices: [0], check: false, impact: 9, options: ['Brief', 'Detailed'] }]
  }, options);
  const question = initial.questions[0];
  const answer = answerQuestion(initial, question.id, 'Brief', options);
  const notes = createClarificationNotes(answer);
  const closure = computeClosure(answer, notes);
  const context = createSharpenContext(answer, notes, closure);
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, request) => {
    requests.push(JSON.parse(request.body));
    return upstream({
      edits: [{ blockId: answer.blocks[0].id, noteId: question.id, reason: 'The answer requests a brief reply.', text: 'A brief answer.' }],
      additions: [],
      questions: []
    });
  };
  try {
    const result = await requestSharpenResult(settings(), answer, notes, closure, context);
    assert.equal(requests.length, 1);
    const sentContext = JSON.parse(requests[0].messages[1].content);
    assert.deepEqual(sentContext.notes, []);
    assert.equal(sentContext.softConstraints[0].answer, 'Brief');
    assert.equal(sentContext.softConstraints[0].constraintStrength, 'soft');
    assert.equal(sentContext.softConstraints[0].pendingApplication, true);
    assert.equal(result.answer.blocks[0].text, 'A brief answer.');
    assert.deepEqual(createClarificationNotes(result.answer), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
