import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addSideQuestion,
  answerOpenQuestion,
  applyEmptyRefinement,
  applySharpenResponse,
  approveEscalation,
  bootstrapArtifact,
  classifyAnnotation,
  classifyIntent,
  computeClosure,
  createSideQuestionContext,
  createSharpenContext,
  deriveSynthesis,
  exportMarkdown,
  markQuestionUnresolved,
  moveSideQuestion,
  sharpenWithoutAnnotations
} from '../public/core.js';

const NOW = '2026-12-24T12:00:00.000Z';

function options() {
  let counter = 0;
  return { idFactory: prefix => `${prefix}-${++counter}`, now: NOW };
}

function fixture() {
  const opts = options();
  const artifact = bootstrapArtifact('Test recommendation list', {
    title: 'Test list',
    items: [
      { name: 'Alpha', thesis: 'Alpha is the foundational choice for this list.', confidence: 0.8, dependencies: ['shared', 'alpha'] },
      { name: 'Beta', thesis: 'Beta provides a practical case study for readers.', confidence: 0.7, dependencies: ['shared', 'beta'] },
      { name: 'Gamma', thesis: 'Gamma offers an unrelated advanced perspective.', confidence: 0.9, dependencies: ['gamma'] }
    ],
    openQuestions: [
      { origin: 'needs-user-input', claimItemIndex: 0, question: 'Theory or cases?', affectedItemIndices: [0, 1] },
      { origin: 'needs-research', claimItemIndex: 2, question: 'Is Gamma current?', affectedItemIndices: [2] }
    ]
  }, opts);
  return { artifact, opts };
}

function annotate(artifact, id, text, itemIds, types, verdict = null, status = 'pending') {
  const annotation = { id, text, itemIds, types, verdict, status, createdStep: artifact.step, createdAt: NOW, appliedStep: null };
  artifact.annotations.push(annotation);
  return annotation;
}

function keptFixture() {
  const value = fixture();
  const annotation = annotate(value.artifact, 'keep-alpha', 'Keep this', [value.artifact.items[0].id], ['evaluation'], 'positive');
  const closure = computeClosure(value.artifact, [annotation]);
  const result = applyEmptyRefinement(value.artifact, [annotation], closure, value.opts);
  value.artifact = result.artifact;
  return value;
}

function rejectedFixture() {
  const value = fixture();
  const annotation = annotate(value.artifact, 'reject-alpha', 'Too pop-sci', [value.artifact.items[0].id], ['evaluation'], 'negative');
  const closure = computeClosure(value.artifact, [annotation]);
  const result = applyEmptyRefinement(value.artifact, [annotation], closure, value.opts);
  value.artifact = result.artifact;
  return value;
}

test('bootstrap declares item anatomy and derives question impact and synthesis', () => {
  const { artifact } = fixture();
  assert.equal(artifact.structure, 'list');
  assert.equal(artifact.items.length, 3);
  assert.deepEqual(artifact.items[0].provenance.causes, ['initial-generation']);
  assert.equal(artifact.openQuestions[0].impact, 2);
  assert.equal(artifact.synthesis[0].kind, 'summary');
  assert.deepEqual(artifact.synthesis[0].derivedFrom, artifact.items.map(item => item.id));
  assert.equal(artifact.versions.length, 1);
});

test('no-annotation Sharpen is a byte-identical fixpoint', () => {
  const { artifact } = keptFixture();
  const before = JSON.stringify(artifact);
  const result = sharpenWithoutAnnotations(artifact);
  assert.strictEqual(result.artifact, artifact);
  assert.equal(JSON.stringify(result.artifact), before);
  assert.deepEqual(result.diff, []);
});

test('explicit keep applies locally and conserves every other item', () => {
  const { artifact, opts } = fixture();
  const untouched = JSON.stringify(artifact.items[1]);
  const annotation = annotate(artifact, 'keep-1', 'Keep this', [artifact.items[0].id], ['evaluation'], 'positive');
  const closure = computeClosure(artifact, [annotation]);
  const result = applyEmptyRefinement(artifact, [annotation], closure, opts);
  assert.equal(result.artifact.items[0].status, 'kept');
  assert.equal(result.artifact.annotations[0].status, 'applied');
  assert.equal(JSON.stringify(result.artifact.items[1]), untouched);
  assert.equal(result.diff[0].changeType, 'status');
  assert.match(deriveSynthesis(result.artifact)[0].content, /1 kept/);
});

test('rejection stays visible, records its reason, and flags dependent questions', () => {
  const { artifact, opts } = rejectedFixture();
  const rejected = artifact.items[0];
  assert.equal(rejected.status, 'rejected');
  assert.equal(artifact.items.length, 3);
  assert.equal(artifact.rejectionRegister[0].reason, 'Too pop-sci');
  assert.equal(artifact.openQuestions[0].shaky, true);
  assert.match(exportMarkdown(artifact), /Rejection reason: Too pop-sci/);
  assert.equal(opts.now, NOW);
});

test('correction closure follows shared dependencies and copies the complement', () => {
  const { artifact, opts } = fixture();
  const originalGamma = JSON.stringify(artifact.items[2]);
  const annotation = annotate(artifact, 'correct-1', 'The shared claim needs correction', [artifact.items[0].id], ['correction']);
  const closure = computeClosure(artifact, [annotation]);
  assert.deepEqual(new Set(closure.itemIds), new Set([artifact.items[0].id, artifact.items[1].id]));
  const context = createSharpenContext(artifact, [annotation], closure);
  assert.deepEqual(context.editableItems.map(item => item.id), closure.itemIds);
  assert.equal(context.editableItems.some(item => item.id === artifact.items[2].id), false);
  const result = applySharpenResponse(artifact, [annotation], {
    edits: [{ itemId: artifact.items[0].id, causeAnnotationId: annotation.id, justification: 'Alpha declares the corrected shared claim.', thesis: 'Alpha now reflects the corrected shared claim.' }],
    additions: []
  }, closure, opts);
  assert.equal(JSON.stringify(result.artifact.items[2]), originalGamma);
  assert.equal(result.artifact.items[0].history.length, 2);
  assert.equal(result.diff[0].causeAnnotationId, annotation.id);
});

test('out-of-scope edits fail atomically without partial diffs', () => {
  const { artifact, opts } = fixture();
  const annotation = annotate(artifact, 'correct-1', 'Correct Alpha only', [artifact.items[0].id], ['correction']);
  artifact.items[1].dependencies = ['beta'];
  artifact.items[2].dependencies = ['gamma'];
  const closure = computeClosure(artifact, [annotation]);
  const before = JSON.stringify(artifact);
  assert.throws(() => applySharpenResponse(artifact, [annotation], {
    edits: [{ itemId: artifact.items[2].id, causeAnnotationId: annotation.id, justification: 'Invalid scope.', thesis: 'Gamma changed outside scope.' }]
  }, closure, opts), /outside the entailment closure/);
  assert.equal(JSON.stringify(artifact), before);
  assert.equal(artifact.annotations[0].status, 'pending');
});

test('missing justification chains fail atomically', () => {
  const { artifact, opts } = fixture();
  const annotation = annotate(artifact, 'correct-1', 'Correct Alpha', [artifact.items[0].id], ['correction']);
  artifact.items[1].dependencies = ['beta'];
  const closure = computeClosure(artifact, [annotation]);
  const before = JSON.stringify(artifact);
  assert.throws(() => applySharpenResponse(artifact, [annotation], {
    edits: [{ itemId: artifact.items[0].id, causeAnnotationId: annotation.id, thesis: 'Changed without a reason.' }]
  }, closure, opts), /no justification chain/);
  assert.equal(JSON.stringify(artifact), before);
});

test('kept items escalate instead of thawing and explicit approval re-arms the annotation', () => {
  const { artifact, opts } = keptFixture();
  const keptBefore = JSON.stringify(artifact.items[0]);
  const annotation = annotate(artifact, 'correct-kept', 'Correct the kept claim', [artifact.items[0].id], ['correction']);
  artifact.items[1].dependencies = ['beta'];
  const closure = computeClosure(artifact, [annotation]);
  assert.deepEqual(closure.escalationItemIds, [artifact.items[0].id]);
  const result = applySharpenResponse(artifact, [annotation], {
    edits: [{ itemId: artifact.items[0].id, causeAnnotationId: annotation.id, justification: 'Model attempted a protected edit.', thesis: 'Protected thesis changed.' }]
  }, closure, opts);
  assert.equal(JSON.stringify(result.artifact.items[0]), keptBefore);
  assert.equal(result.warnings.length, 1);
  const escalation = result.artifact.openQuestions.find(question => question.metadata.escalationItemId === artifact.items[0].id);
  assert.ok(escalation);
  const approved = approveEscalation(result.artifact, escalation.id, opts);
  assert.equal(approved.items[0].status, 'proposed');
  assert.equal(approved.annotations.at(-1).status, 'pending');
  assert.equal(approved.annotations.at(-1).escalationOf, annotation.id);
});

test('more-like-this uses a kept item as an example without escalation', () => {
  const { artifact } = keptFixture();
  const annotation = annotate(artifact, 'more-1', 'More like this', [artifact.items[0].id], ['direction', 'evaluation'], 'positive');
  const closure = computeClosure(artifact, [annotation]);
  assert.equal(closure.additionAllowed, true);
  assert.deepEqual(closure.escalationItemIds, []);
});

test('global directions surface kept-item conflicts', () => {
  const { artifact } = keptFixture();
  const annotation = annotate(artifact, 'direction-all', 'Make everything shorter', [], ['direction']);
  const closure = computeClosure(artifact, [annotation]);
  assert.equal(closure.itemIds.length, 3);
  assert.deepEqual(closure.escalationItemIds, [artifact.items[0].id]);
});

test('resurrection gate blocks overlap unless the model argues what changed', () => {
  const blocked = rejectedFixture();
  const rejectedId = blocked.artifact.items[0].id;
  const direction = annotate(blocked.artifact, 'direction-1', 'More case studies', [blocked.artifact.items[1].id], ['direction']);
  const closure = computeClosure(blocked.artifact, [direction]);
  const addition = { causeAnnotationId: direction.id, justification: 'Direction requests another case.', name: 'Alpha', thesis: 'Alpha is the foundational choice for this list.', confidence: 0.6, dependencies: ['shared'] };
  const blockedResult = applySharpenResponse(blocked.artifact, [direction], { additions: [addition] }, closure, blocked.opts);
  assert.equal(blockedResult.artifact.items.length, 3);
  assert.equal(blockedResult.metrics.blockedResurrections, 1);
  assert.match(blockedResult.warnings[0], /Blocked/);

  const allowed = rejectedFixture();
  const allowedRejectedId = allowed.artifact.items[0].id;
  const allowedDirection = annotate(allowed.artifact, 'direction-1', 'More case studies', [allowed.artifact.items[1].id], ['direction']);
  const allowedClosure = computeClosure(allowed.artifact, [allowedDirection]);
  const allowedResult = applySharpenResponse(allowed.artifact, [allowedDirection], {
    additions: [{ ...addition, causeAnnotationId: allowedDirection.id, resurrectionOf: allowedRejectedId, resurrectionReason: 'The new edition adds the requested empirical case studies.' }]
  }, allowedClosure, allowed.opts);
  assert.equal(allowedResult.artifact.items.length, 4);
  assert.equal(allowedResult.diff[0].changeType, 'resurrection');
  assert.equal(rejectedId, allowedRejectedId);
});

test('an explicit positive verdict can re-accept a rejected item', () => {
  const { artifact, opts } = rejectedFixture();
  const rejectedId = artifact.items[0].id;
  const annotation = annotate(artifact, 'reaccept-1', 'Keep this after reconsideration', [rejectedId], ['evaluation'], 'positive');
  const closure = computeClosure(artifact, [annotation]);
  assert.ok(closure.itemIds.includes(rejectedId));
  const result = applyEmptyRefinement(artifact, [annotation], closure, opts);
  assert.equal(result.artifact.items[0].status, 'kept');
  assert.equal(result.artifact.rejectionRegister[0].reacceptedStep, result.artifact.step);
});

test('undecided targeting becomes an open question instead of a guessed edit', () => {
  const { artifact, opts } = fixture();
  const beforeItems = JSON.stringify(artifact.items);
  const annotation = annotate(artifact, 'correction-unknown', 'Correct the year', [], ['correction']);
  const closure = computeClosure(artifact, [annotation]);
  assert.equal(closure.undecided.length, 1);
  const result = applyEmptyRefinement(artifact, [annotation], closure, opts);
  assert.equal(JSON.stringify(result.artifact.items), beforeItems);
  assert.equal(result.artifact.openQuestions.at(-1).metadata.undecided, true);
  assert.match(result.artifact.versions.at(-1).note, /empty entailment closure/);
});

test('question answers are immediate local diffs and research failures stay visible', () => {
  const { artifact, opts } = fixture();
  const beforeItems = JSON.stringify(artifact.items);
  const answered = answerOpenQuestion(artifact, artifact.openQuestions[0].id, 'Case studies', opts);
  assert.equal(answered.openQuestions[0].status, 'resolved');
  assert.equal(answered.openQuestions[0].answer, 'Case studies');
  assert.equal(answered.versions.at(-1).diff[0].changeType, 'answer');
  assert.equal(JSON.stringify(answered.items), beforeItems);
  const unresolved = markQuestionUnresolved(answered, answered.openQuestions[1].id, opts);
  assert.equal(unresolved.openQuestions[1].status, 'unresolved');
  assert.equal(unresolved.openQuestions[1].residualUncertainty, 'low confidence');
});

test('side-question context excludes rejected items, pending annotations, and transcripts', () => {
  const { artifact, opts } = rejectedFixture();
  const pending = annotate(artifact, 'pending-1', 'Pending correction', [artifact.items[1].id], ['correction']);
  const context = createSideQuestionContext(artifact, artifact.items[1].id, 'What does Beta mean?');
  assert.equal(context.currentArtifactItems.some(item => item.status === 'rejected'), false);
  assert.equal(context.appliedAnnotations.some(annotation => annotation.id === pending.id), false);
  assert.equal(context.pendingAnnotationsExcluded, true);
  assert.equal(context.chatTranscriptExcluded, true);
  assert.equal(context.otherSideQuestionThreadsExcluded, true);
  const beforeItems = JSON.stringify(artifact.items);
  const withQuestion = addSideQuestion(artifact, artifact.items[1].id, 'What does Beta mean?', 'A local answer.', [], opts);
  assert.equal(JSON.stringify(withQuestion.items), beforeItems);
  assert.equal(withQuestion.step, artifact.step);
  const moved = moveSideQuestion(withQuestion, withQuestion.sideQuestions[0].id, artifact.items[2].id);
  assert.equal(moved.sideQuestions[0].itemId, artifact.items[2].id);
});

test('annotation and intent classification preserve overlapping meanings', () => {
  assert.deepEqual(classifyAnnotation('More like this'), { types: ['direction', 'evaluation'], verdict: 'positive' });
  assert.deepEqual(classifyAnnotation('The edition is 2019, not 2021'), { types: ['correction'], verdict: null });
  assert.equal(classifyAnnotation('Too pop-sci').verdict, 'negative');
  assert.equal(classifyIntent({ text: 'What does chapter 3 mean?', hasArtifact: true, selectedCount: 1, hasAnchor: true }), 'side-question');
  assert.equal(classifyIntent({ text: 'More case studies', hasArtifact: true, selectedCount: 0, hasAnchor: false }), 'artifact-feedback');
  assert.equal(classifyIntent({ text: 'Recommend trips', hasArtifact: false, selectedCount: 0, hasAnchor: false }), 'new-task');
});

test('Markdown export includes current state, questions, and per-item history', () => {
  const { artifact } = keptFixture();
  const markdown = exportMarkdown(artifact);
  assert.match(markdown, /# Test list/);
  assert.match(markdown, /Alpha.*kept/);
  assert.match(markdown, /## Open questions/);
  assert.match(markdown, /History:/);
  assert.match(markdown, /## Refinement history/);
});

test('task-like input opens a new artifact while feedback stays on the active artifact', () => {
  assert.equal(classifyIntent({ text: 'Recommend trips to Kyoto', hasArtifact: true, selectedCount: 0, hasAnchor: true }), 'new-task');
  assert.equal(classifyIntent({ text: 'Give me more case studies', hasArtifact: true, selectedCount: 0, hasAnchor: false }), 'artifact-feedback');
});

test('rejected items cannot be side-question targets', () => {
  const { artifact } = rejectedFixture();
  assert.throws(() => createSideQuestionContext(artifact, artifact.items[0].id, 'Why was this rejected?'), /excluded/);
});

test('explicit re-acceptance never leaks rejected content into model context', () => {
  const { artifact } = rejectedFixture();
  const rejectedId = artifact.items[0].id;
  const reaccept = annotate(artifact, 'reaccept-1', 'Keep this after reconsideration', [rejectedId], ['evaluation'], 'positive');
  const direction = annotate(artifact, 'direction-1', 'More case studies', [artifact.items[1].id], ['direction']);
  const closure = computeClosure(artifact, [reaccept, direction]);
  const context = createSharpenContext(artifact, [reaccept, direction], closure);
  assert.equal(context.protectedItems.some(item => item.id === rejectedId), false);
  assert.equal(context.editableItems.some(item => item.id === rejectedId), false);
  assert.equal(context.rejectedItemsExcluded, true);
});
