import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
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
  createReplyMessages,
  createSharpenContext,
  createSharpenMessages,
  exportChatMarkdown,
  markQuestionUnresolved,
  moveFollowup,
  sharpenWithoutNotes,
  skipQuestion
} from '../public/core.js';

const NOW = '2026-12-24T12:00:00.000Z';

function options() {
  let counter = 0;
  return { idFactory: prefix => `${prefix}-${++counter}`, now: NOW };
}

function fixture() {
  const opts = options();
  const answer = bootstrapAnswer({
    blocks: [
      { kind: 'sentence', group: 0, text: 'Photosynthesis converts light into chemical energy.', confidence: 0.9, dependencies: ['photosynthesis', 'light'], status: 'kept' },
      { kind: 'sentence', group: 0, text: 'It occurs in chloroplasts.', confidence: 0.8, dependencies: ['chloroplasts'] },
      { kind: 'bullet', group: null, text: 'Light-dependent reactions happen in thylakoid membranes.', confidence: 0.75, dependencies: ['thylakoid'] },
      { kind: 'bullet', group: null, text: 'The Calvin cycle uses ATP and NADPH.', confidence: 0.85, dependencies: ['Calvin cycle'] }
    ],
    questions: [
      { blockIndex: 0, question: 'Do you want the light reactions or the Calvin cycle first?', affectedBlockIndices: [0, 1], check: false },
      { blockIndex: 2, question: 'Should the membrane detail be checked?', affectedBlockIndices: [2], check: true }
    ]
  }, opts);
  return { answer, opts };
}

function annotate(answer, id, text, blockIds, types, verdict = null, status = 'pending') {
  const note = { id, text, blockIds, types, verdict, status, createdStep: answer.step, createdAt: NOW, appliedStep: null };
  answer.notes.push(note);
  return note;
}

function keptFixture() {
  const value = fixture();
  const note = annotate(value.answer, 'keep-1', 'Keep this', [value.answer.blocks[0].id], ['evaluation'], 'positive');
  const closure = computeClosure(value.answer, [note]);
  value.answer = applyEmptyRefinement(value.answer, [note], closure, value.opts).answer;
  return value;
}

function removedFixture() {
  const value = fixture();
  const note = annotate(value.answer, 'remove-1', 'Remove this detail', [value.answer.blocks[0].id], ['evaluation'], 'negative');
  const closure = computeClosure(value.answer, [note]);
  value.answer = applyEmptyRefinement(value.answer, [note], closure, value.opts).answer;
  return value;
}

test('ordinary prose and bullets share one generic reply model', () => {
  const { answer } = fixture();
  assert.equal(answer.role, 'assistant');
  assert.equal(answer.blocks.length, 4);
  assert.equal(answer.blocks[0].kind, 'sentence');
  assert.equal(answer.blocks[1].group, answer.blocks[0].group);
  assert.equal(answer.blocks[2].kind, 'bullet');
  assert.equal(answer.blocks[0].status, 'proposed');
  assert.equal(answer.questions[0].impact, 2);
  assert.equal(answer.questions[1].kind, 'check');
  assert.equal(answer.versions.length, 1);
});

test('clarifications support whole-reply scope, impact, presets, and a ten-question cap', () => {
  const answer = bootstrapAnswer({
    blocks: [{ kind: 'sentence', group: 0, text: 'A complete starting answer.' }],
    questions: Array.from({ length: 12 }, (_, index) => ({
      blockIndex: null,
      question: `Question ${index + 1}?`,
      affectedBlockIndices: [],
      check: false,
      impact: [1, 3, 2, 5, 4, 7, 6, 9, 8, 1, 1, 10][index],
      options: ['One', 'Two', 'Two', 'Three', 'Four', 'Five', 'Six']
    }))
  }, options());
  assert.equal(answer.questions.length, 10);
  assert.equal(answer.questions[0].blockId, null);
  assert.deepEqual(answer.questions[0].affectedBlockIds, []);
  assert.equal(answer.questions[0].source, 'clarification');
  assert.equal(answer.questions[0].question, 'Question 12?');
  assert.equal(answer.questions[0].impact, 10);
  assert.equal(answer.questions[9].impact, 1);
  assert.deepEqual(answer.questions[0].options, ['One', 'Two', 'Three', 'Four', 'Five']);
  assert.equal(answer.questions[0].appliedStep, null);
});

test('paragraph input is split into selectable sentences in the same paragraph', () => {
  const { answer } = (() => {
    const opts = options();
    return { answer: bootstrapAnswer({ blocks: [{ kind: 'paragraph', text: 'First sentence. Second sentence! Third sentence?' }] }, opts) };
  })();
  assert.equal(answer.blocks.length, 3);
  assert.deepEqual(answer.blocks.map(block => block.kind), ['sentence', 'sentence', 'sentence']);
  assert.deepEqual(new Set(answer.blocks.map(block => block.group)).size, 1);
});

test('chat titles and normal reply context come from the conversation', () => {
  const opts = options();
  const chat = createChat('Explain photosynthesis simply', opts);
  const answer = bootstrapAnswer({ blocks: [{ kind: 'sentence', group: 0, text: 'Plants use light to make energy.' }] }, opts);
  chat.messages.push(answer);
  const followup = { id: 'user-followup', role: 'user', text: 'What about algae?', createdAt: NOW };
  chat.messages.push(followup);
  const messages = createReplyMessages(DEFAULT_SETTINGS, chat, followup.id);
  const context = JSON.parse(messages[1].content);
  assert.equal(chat.title, 'Explain photosynthesis simply');
  assert.equal(context.messages.at(-1).text, 'What about algae?');
  assert.equal(context.messages.length, 3);
  assert.match(messages[0].content, /Answer naturally and directly/);
});

test('no-note Sharpen is a byte-identical fixpoint', () => {
  const { answer } = keptFixture();
  const before = JSON.stringify(answer);
  const result = sharpenWithoutNotes(answer);
  assert.strictEqual(result.answer, answer);
  assert.equal(JSON.stringify(result.answer), before);
  assert.deepEqual(result.changes, []);
});

test('keep applies locally and conserves every other passage', () => {
  const { answer, opts } = fixture();
  const untouched = JSON.stringify(answer.blocks[1]);
  const note = annotate(answer, 'keep-1', 'Keep this', [answer.blocks[0].id], ['evaluation'], 'positive');
  const closure = computeClosure(answer, [note]);
  const result = applyEmptyRefinement(answer, [note], closure, opts);
  assert.equal(result.answer.blocks[0].status, 'kept');
  assert.equal(result.answer.notes[0].status, 'applied');
  assert.equal(JSON.stringify(result.answer.blocks[1]), untouched);
  assert.equal(result.changes[0].changeType, 'status');
});

test('removed text stays visible with its reason and flags related questions', () => {
  const { answer } = removedFixture();
  assert.equal(answer.blocks[0].status, 'rejected');
  assert.equal(answer.blocks.length, 4);
  assert.equal(answer.removedRegister[0].reason, 'Remove this detail');
  assert.equal(answer.questions[0].shaky, true);
  const chat = createChat('Explain photosynthesis', options());
  chat.messages.push(answer);
  assert.match(exportChatMarkdown(chat), /Removed: Remove this detail/);
});

test('correction scope follows declared relationships and copies the complement', () => {
  const { answer, opts } = fixture();
  answer.blocks[1].dependencies = ['photosynthesis'];
  answer.blocks[2].dependencies = ['thylakoid'];
  answer.blocks[3].dependencies = ['Calvin cycle'];
  const untouched = JSON.stringify(answer.blocks[3]);
  const note = annotate(answer, 'correct-1', 'Correct the light claim', [answer.blocks[0].id], ['correction']);
  const closure = computeClosure(answer, [note]);
  assert.deepEqual(new Set(closure.blockIds), new Set([answer.blocks[0].id, answer.blocks[1].id]));
  const context = createSharpenContext(answer, [note], closure);
  assert.deepEqual(context.editableBlocks.map(block => block.id), closure.blockIds);
  const result = applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[0].id, noteId: note.id, reason: 'The note corrects the shared light claim.', text: 'Photosynthesis stores light energy in chemical form.' }]
  }, closure, opts);
  assert.equal(JSON.stringify(result.answer.blocks[3]), untouched);
  assert.equal(result.answer.blocks[0].history.length, 2);
  assert.equal(result.changes[0].noteId, note.id);
});

test('out-of-scope edits fail atomically', () => {
  const { answer, opts } = fixture();
  answer.blocks[1].dependencies = ['chloroplasts'];
  answer.blocks[2].dependencies = ['thylakoid'];
  answer.blocks[3].dependencies = ['Calvin cycle'];
  const note = annotate(answer, 'correct-1', 'Correct only the first sentence', [answer.blocks[0].id], ['correction']);
  answer.blocks[0].dependencies = ['light'];
  const closure = computeClosure(answer, [note]);
  const before = JSON.stringify(answer);
  assert.throws(() => applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[3].id, noteId: note.id, reason: 'Invalid edit.', text: 'Changed outside scope.' }]
  }, closure, opts), /outside the requested scope/);
  assert.equal(JSON.stringify(answer), before);
  assert.equal(answer.notes[0].status, 'pending');
});

test('edits without reasons fail atomically', () => {
  const { answer, opts } = fixture();
  const note = annotate(answer, 'correct-1', 'Correct this', [answer.blocks[0].id], ['correction']);
  const closure = computeClosure(answer, [note]);
  const before = JSON.stringify(answer);
  assert.throws(() => applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[0].id, noteId: note.id, text: 'Changed without a reason.' }]
  }, closure, opts), /no reason/);
  assert.equal(JSON.stringify(answer), before);
});

test('kept text escalates instead of changing and approval re-arms the note', () => {
  const { answer, opts } = keptFixture();
  answer.blocks[1].dependencies = ['chloroplasts'];
  answer.blocks[2].dependencies = ['thylakoid'];
  answer.blocks[3].dependencies = ['Calvin cycle'];
  answer.blocks[0].dependencies = ['light'];
  const keptBefore = JSON.stringify(answer.blocks[0]);
  const note = annotate(answer, 'correct-kept', 'Correct the kept sentence', [answer.blocks[0].id], ['correction']);
  const closure = computeClosure(answer, [note]);
  assert.deepEqual(closure.escalationBlockIds, [answer.blocks[0].id]);
  const result = applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[0].id, noteId: note.id, reason: 'Attempted protected edit.', text: 'Changed kept text.' }]
  }, closure, opts);
  assert.equal(JSON.stringify(result.answer.blocks[0]), keptBefore);
  assert.equal(result.warnings.length, 1);
  const escalation = result.answer.questions.find(question => question.metadata.escalationBlockId === answer.blocks[0].id);
  assert.ok(escalation);
  const approved = approveEscalation(result.answer, escalation.id, opts);
  assert.equal(approved.blocks[0].status, 'proposed');
  assert.equal(approved.notes.at(-1).status, 'pending');
  assert.equal(approved.notes.at(-1).escalationOf, note.id);
});

test('targeted expansion does not thaw kept text but global directions surface conflicts', () => {
  const targeted = keptFixture();
  const targetNote = annotate(targeted.answer, 'expand-1', 'Expand this', [targeted.answer.blocks[0].id], ['direction']);
  const targetedClosure = computeClosure(targeted.answer, [targetNote]);
  assert.deepEqual(targetedClosure.escalationBlockIds, []);
  const globalNote = annotate(targeted.answer, 'expand-all', 'Make everything shorter', [], ['direction']);
  const globalClosure = computeClosure(targeted.answer, [globalNote]);
  assert.deepEqual(globalClosure.escalationBlockIds, [targeted.answer.blocks[0].id]);
});

test('removed text cannot return without an explicit explanation', () => {
  const blocked = removedFixture();
  const removedId = blocked.answer.blocks[0].id;
  const direction = annotate(blocked.answer, 'direction-1', 'Add another detail', [blocked.answer.blocks[1].id], ['direction']);
  const closure = computeClosure(blocked.answer, [direction]);
  const addition = { noteId: direction.id, reason: 'The note asks for another detail.', text: 'Photosynthesis converts light into chemical energy.', kind: 'sentence', group: 1, confidence: 0.7, dependencies: ['light'] };
  const blockedResult = applySharpenResponse(blocked.answer, [direction], { additions: [addition] }, closure, blocked.opts);
  assert.equal(blockedResult.answer.blocks.length, 4);
  assert.equal(blockedResult.metrics.blockedResurrections, 1);

  const allowed = removedFixture();
  const allowedRemovedId = allowed.answer.blocks[0].id;
  const allowedNote = annotate(allowed.answer, 'direction-1', 'Add another detail', [allowed.answer.blocks[1].id], ['direction']);
  const allowedClosure = computeClosure(allowed.answer, [allowedNote]);
  const allowedResult = applySharpenResponse(allowed.answer, [allowedNote], {
    additions: [{ ...addition, noteId: allowedNote.id, replacesRemovedId: allowedRemovedId, resurrectionReason: 'You asked for this exact detail back with more context.' }]
  }, allowedClosure, allowed.opts);
  assert.equal(allowedResult.answer.blocks.length, 5);
  assert.equal(allowedResult.changes[0].changeType, 'resurrection');
  assert.equal(removedId, allowedRemovedId);
});

test('an explicit keep can restore removed text without leaking it into model context', () => {
  const { answer, opts } = removedFixture();
  const removedId = answer.blocks[0].id;
  const restore = annotate(answer, 'restore-1', 'Keep this after reconsideration', [removedId], ['evaluation'], 'positive');
  const direction = annotate(answer, 'direction-1', 'Add another detail', [answer.blocks[1].id], ['direction']);
  const closure = computeClosure(answer, [restore, direction]);
  const context = createSharpenContext(answer, [restore, direction], closure);
  assert.equal(context.protectedBlocks.some(block => block.id === removedId), false);
  assert.equal(context.editableBlocks.some(block => block.id === removedId), false);
  const result = applyEmptyRefinement(answer, [restore], computeClosure(answer, [restore]), opts);
  assert.equal(result.answer.blocks[0].status, 'kept');
  assert.equal(result.answer.removedRegister[0].reacceptedStep, result.answer.step);
});

test('unclear note targeting becomes a question instead of a guessed edit', () => {
  const { answer, opts } = fixture();
  const before = JSON.stringify(answer.blocks);
  const note = annotate(answer, 'correct-unknown', 'Correct the year', [], ['correction']);
  const closure = computeClosure(answer, [note]);
  assert.equal(closure.undecided.length, 1);
  const result = applyEmptyRefinement(answer, [note], closure, opts);
  assert.equal(JSON.stringify(result.answer.blocks), before);
  assert.equal(result.answer.questions.at(-1).metadata.undecided, true);
});

test('structure requests can change prose into bullets inside the requested scope', () => {
  const { answer, opts } = fixture();
  const note = annotate(answer, 'structure-1', 'Turn this into a bullet', [answer.blocks[0].id], ['structure', 'direction']);
  const closure = computeClosure(answer, [note]);
  const result = applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[0].id, noteId: note.id, reason: 'You asked for a bullet.', kind: 'bullet', group: null }]
  }, closure, opts);
  assert.equal(result.answer.blocks[0].kind, 'bullet');
  assert.equal(result.answer.blocks[0].group, null);
});

test('question answers are immediate and unchecked questions remain visible', () => {
  const { answer, opts } = fixture();
  const before = JSON.stringify(answer.blocks);
  const answered = answerQuestion(answer, answer.questions[0].id, 'Start with the light reactions.', opts);
  assert.equal(answered.questions[0].status, 'resolved');
  assert.equal(answered.questions[0].answer, 'Start with the light reactions.');
  assert.equal(answered.versions.at(-1).changes[0].changeType, 'answer');
  assert.equal(JSON.stringify(answered.blocks), before);
  const unresolved = markQuestionUnresolved(answered, answered.questions[1].id);
  assert.equal(unresolved.questions[1].status, 'unresolved');
  assert.equal(unresolved.questions[1].residualUncertainty, 'low confidence');
});

test('answered clarifications are soft context and skipped questions are excluded', () => {
  const { answer, opts } = fixture();
  const clarification = answer.questions[0];
  answer.questions.push({
    ...JSON.parse(JSON.stringify(clarification)),
    id: 'question-skipped',
    question: 'Should this skipped preference be used?',
    status: 'open',
    answer: ''
  });
  const answered = answerQuestion(answer, clarification.id, 'Start with the light reactions.', opts);
  const skipped = skipQuestion(answered, 'question-skipped', opts);
  const notes = createClarificationNotes(skipped);
  assert.deepEqual(notes.map(note => note.questionId), [clarification.id]);
  assert.equal(notes[0].text, 'Start with the light reactions.');
  assert.equal(skipped.questions.find(question => question.id === 'question-skipped').status, 'skipped');

  const chat = createChat('Explain photosynthesis', opts);
  chat.messages.push(skipped);
  const followup = { id: 'user-followup', role: 'user', text: 'Continue.', createdAt: NOW };
  chat.messages.push(followup);
  const replyMessages = createReplyMessages(DEFAULT_SETTINGS, chat, followup.id);
  const replyContext = JSON.parse(replyMessages[1].content);
  const assistant = replyContext.messages.find(message => message.role === 'assistant');
  assert.equal(assistant.clarifications.length, 1);
  assert.equal(assistant.clarifications[0].constraintStrength, 'soft');
  assert.equal(assistant.clarifications[0].answer, 'Start with the light reactions.');
  assert.equal(JSON.stringify(replyContext).includes('skipped preference'), false);
  assert.match(replyMessages[0].content, /soft preferences/);

  const closure = computeClosure(skipped, notes);
  const context = createSharpenContext(skipped, notes, closure);
  assert.deepEqual(context.notes, []);
  assert.equal(context.softConstraints.length, 1);
  assert.equal(context.softConstraints[0].pendingApplication, true);
  const sharpenMessages = createSharpenMessages(DEFAULT_SETTINGS, context);
  assert.match(sharpenMessages[0].content, /not commands/);
  assert.equal(sharpenMessages[1].content.includes('skipped preference'), false);

  const targetId = clarification.affectedBlockIds[0];
  const result = applySharpenResponse(skipped, notes, {
    edits: [{ blockId: targetId, noteId: clarification.id, reason: 'Use the stated preference.', text: 'Start with the light reactions.' }],
    additions: [],
    questions: []
  }, closure, opts);
  assert.equal(result.answer.blocks.find(block => block.id === targetId).text, 'Start with the light reactions.');
  assert.equal(result.answer.questions.find(question => question.id === clarification.id).appliedStep, result.answer.step);
  assert.deepEqual(createClarificationNotes(result.answer), []);
  assert.equal(skipped.blocks.find(block => block.id === targetId).text, 'Photosynthesis converts light into chemical energy.');
});

test('soft preferences do not unlock kept text or create annotation escalations', () => {
  const { answer, opts } = keptFixture();
  const clarification = answer.questions[0];
  clarification.blockId = null;
  clarification.affectedBlockIds = [];
  const answered = answerQuestion(answer, clarification.id, 'Keep the explanation concise.', opts);
  const notes = createClarificationNotes(answered);
  const closure = computeClosure(answered, notes);
  const context = createSharpenContext(answered, notes, closure);
  assert.equal(closure.additionAllowed, true);
  assert.deepEqual(closure.escalationBlockIds, []);
  assert.equal(context.protectedBlocks.some(block => block.id === answer.blocks[0].id), true);
  assert.equal(context.editableBlocks.some(block => block.id === answer.blocks[0].id), false);
});

test('soft answer wording never becomes a keep or remove instruction', () => {
  for (const text of ['Keep this', 'Remove this']) {
    const { answer, opts } = fixture();
    const clarification = answer.questions[0];
    const answered = answerQuestion(answer, clarification.id, text, opts);
    const notes = createClarificationNotes(answered);
    const closure = computeClosure(answered, notes);
    const statuses = answered.blocks.map(block => block.status);
    const result = applySharpenResponse(answered, notes, { edits: [], additions: [], questions: [] }, closure, opts);
    assert.deepEqual(result.answer.blocks.map(block => block.status), statuses);
    assert.deepEqual(result.answer.notes, []);
    assert.equal(result.changes.length, 0);
  }
});

test('follow-ups use selected text without chat transcript or pending notes', () => {
  const { answer, opts } = removedFixture();
  const pending = annotate(answer, 'pending-1', 'Pending edit', [answer.blocks[1].id], ['correction']);
  const context = createFollowupContext(answer, answer.blocks[1].id, 'What does this mean?');
  assert.equal(context.currentReply.some(block => block.status === 'rejected'), false);
  assert.equal(context.appliedNotes.some(note => note.id === pending.id), false);
  assert.equal(context.pendingNotesExcluded, true);
  assert.equal(context.chatTranscriptExcluded, true);
  assert.equal(context.otherFollowupsExcluded, true);
  const before = JSON.stringify(answer.blocks);
  const withFollowup = addFollowup(answer, answer.blocks[1].id, 'What does this mean?', 'A short answer.', [], opts);
  assert.equal(JSON.stringify(withFollowup.blocks), before);
  assert.equal(withFollowup.step, answer.step);
  const moved = moveFollowup(withFollowup, withFollowup.replies[0].id, answer.blocks[2].id);
  assert.equal(moved.replies[0].blockId, answer.blocks[2].id);
  assert.throws(() => createFollowupContext(answer, answer.blocks[0].id, 'Why removed?'), /excluded/);
});

test('composer routing distinguishes chat, notes, and selected follow-ups', () => {
  assert.equal(classifyComposer({ text: 'Explain quantum computing', hasSelection: false, hasAnswer: true }), 'chat');
  assert.equal(classifyComposer({ text: 'Make this shorter', hasSelection: false, hasAnswer: true }), 'note-latest');
  assert.equal(classifyComposer({ text: 'Why is this important?', hasSelection: true, hasAnswer: true }), 'question');
  assert.equal(classifyComposer({ text: 'Too technical', hasSelection: true, hasAnswer: true }), 'note');
});

test('note classification preserves corrections and overlapping meanings', () => {
  assert.deepEqual(classifyNote('The edition is 2019, not 2021'), { types: ['correction'], verdict: null });
  assert.equal(classifyNote('Remove this').verdict, 'negative');
  assert.deepEqual(classifyNote('More like this'), { types: ['direction', 'evaluation'], verdict: 'positive' });
});

test('negative critiques request replacements in any domain', () => {
  for (const text of [
    'This has only a 3.6 rating on Goodreads, which is bad!',
    'This hotel is bad!',
    'This proof is bad!'
  ]) {
    assert.deepEqual(classifyNote(text), { types: ['direction', 'evaluation'], verdict: 'negative' });
  }
});

test('a generic critique rejects the original and accepts a new item', () => {
  const { answer, opts } = fixture();
  const text = 'This explanation is bad!';
  const classification = classifyNote(text);
  const note = annotate(answer, 'critique-1', text, [answer.blocks[0].id], classification.types, classification.verdict);
  const closure = computeClosure(answer, [note]);
  const context = createSharpenContext(answer, [note], closure);
  assert.equal(closure.additionAllowed, true);
  assert.equal(context.editableBlocks.length, 0);
  assert.equal(context.protectedBlocks.length, 1);
  assert.deepEqual(context.replacementRequests, [{ noteId: note.id, blockIds: [answer.blocks[0].id], instruction: text, kind: 'sentence', minimumAdditions: 1 }]);
  const result = applySharpenResponse(answer, [note], {
    edits: [],
    additions: [{ noteId: note.id, reason: 'A new item addresses the critique.', text: 'Chlorophyll absorbs photons.', kind: 'sentence', group: 0, confidence: 0.9, dependencies: [] }]
  }, closure, opts);
  assert.equal(result.answer.blocks[0].status, 'rejected');
  assert.equal(result.answer.blocks.length, 5);
  assert.equal(result.answer.blocks[4].text, 'Chlorophyll absorbs photons.');
  assert.equal(result.answer.notes[0].status, 'applied');
});

test('rewriting a criticized item instead of replacing it fails atomically', () => {
  const { answer, opts } = fixture();
  const text = 'This explanation is bad!';
  const classification = classifyNote(text);
  const note = annotate(answer, 'critique-1', text, [answer.blocks[0].id], classification.types, classification.verdict);
  const closure = computeClosure(answer, [note]);
  const before = JSON.stringify(answer);
  assert.throws(() => applySharpenResponse(answer, [note], {
    edits: [{ blockId: answer.blocks[0].id, noteId: note.id, reason: 'Incorrectly rewriting instead of replacing.', text: 'A rewritten version of the same item.' }],
    additions: []
  }, closure, opts), /No completely new replacement/);
  assert.equal(JSON.stringify(answer), before);
});

test('a replacement cannot merely repeat the annotation', () => {
  const { answer, opts } = fixture();
  const text = 'This explanation is bad!';
  const classification = classifyNote(text);
  const note = annotate(answer, 'critique-1', text, [answer.blocks[0].id], classification.types, classification.verdict);
  const closure = computeClosure(answer, [note]);
  const before = JSON.stringify(answer);
  assert.throws(() => applySharpenResponse(answer, [note], {
    edits: [],
    additions: [{ noteId: note.id, reason: 'Incorrectly repeats the note.', text, kind: 'sentence', group: 0, confidence: 0.9, dependencies: [] }]
  }, closure, opts), /merely repeats the note/);
  assert.equal(JSON.stringify(answer), before);
});

test('explicit removal does not request a replacement', () => {
  const { answer, opts } = fixture();
  const classification = classifyNote('Remove this');
  assert.deepEqual(classification, { types: ['evaluation'], verdict: 'negative' });
  const note = annotate(answer, 'remove-1', 'Remove this', [answer.blocks[2].id], classification.types, classification.verdict);
  const closure = computeClosure(answer, [note]);
  const context = createSharpenContext(answer, [note], closure);
  assert.equal(closure.additionAllowed, false);
  assert.deepEqual(context.replacementRequests, []);
  const result = applyEmptyRefinement(answer, [note], closure, opts);
  assert.equal(result.answer.blocks[2].status, 'rejected');
  assert.equal(result.answer.blocks.length, 4);
});

test('pop-sci criticism uses the generic replacement path', () => {
  assert.deepEqual(classifyNote('Too pop-sci'), { types: ['direction', 'evaluation'], verdict: 'negative' });
});

test('chat export contains ordinary messages, notes, follow-ups, and questions', () => {
  const opts = options();
  const chat = createChat('Explain photosynthesis', opts);
  const { answer } = fixture();
  annotate(answer, 'note-1', 'Keep this', [answer.blocks[0].id], ['evaluation'], 'positive', 'applied');
  answer.replies.push({ id: 'followup-1', blockId: answer.blocks[0].id, question: 'Why?', answer: 'Because light drives the reaction.', conflicts: [], createdAt: NOW });
  chat.messages.push(answer);
  const markdown = exportChatMarkdown(chat);
  assert.match(markdown, /\*\*You\*\*/);
  assert.match(markdown, /\*\*Sharpen\*\*/);
  assert.match(markdown, /Note: Keep this/);
  assert.match(markdown, /Follow-up: Why\?/);
  assert.match(markdown, /Question:/);
});
