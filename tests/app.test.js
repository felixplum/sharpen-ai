import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, INTENT_MODEL } from '../public/core/constants.js';
import { addClarifyingQuestions, answerClarifyingQuestion, applyRevision, createArtifact } from '../public/core/model.js';
import { classifyIntent } from '../public/flows/classify.js';
import { renderArtifact, renderRequest } from '../public/ui/render.js';
import { renderSelectionRails, selectionContextForUnits, selectionRailUnits } from '../public/ui/selection.js';
import { renderThreadCard, splitOpenQuestions } from '../public/ui/threads.js';

function upstream(content, status = 200) {
  return new Response(JSON.stringify(status === 200 ? {
    choices: [{ finish_reason: 'stop', message: { content } }]
  } : { error: content }), { status, headers: { 'Content-Type': 'application/json' } });
}

function settings() {
  return { ...DEFAULT_SETTINGS, apiRoute: '/api/mistral', timeoutMs: 1000 };
}

test('Nano classifies a change request phrased as a question as feedback', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return upstream('{"intent":"feedback"}');
  };
  try {
    const intent = await classifyIntent(settings(), 'Could you shorten this?', { quote: 'A long passage', surroundingText: 'The complete paragraph' });
    assert.equal(intent, 'feedback');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, INTENT_MODEL);
    assert.equal(requests[0].model, 'mistral-5-nano');
    assert.equal(requests[0].temperature, 1);
    assert.equal(requests[0].maxTokens, 256);
    assert.equal(requests[0].reasoningEffort, 'low');
    assert.equal(requests[0].json, true);
    assert.match(requests[0].messages[0].content, /change requests phrased as questions/);
    const payload = JSON.parse(requests[0].messages[1].content);
    assert.equal(payload.message, 'Could you shorten this?');
    assert.equal(payload.selectedText, 'A long passage');
    assert.equal(payload.surroundingText, 'The complete paragraph');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Nano can classify an information request as a question without changing the reply', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = JSON.parse(options.body);
    return upstream([
      { type: 'thinking', thinking: [{ type: 'text', text: 'private reasoning' }] },
      { type: 'text', text: '{"intent":"question"}' }
    ]);
  };
  try {
    const intent = await classifyIntent(settings(), 'This sounds surprising?', { messages: [] });
    assert.equal(intent, 'question');
    assert.equal(request.model, 'mistral-5-nano');
    assert.equal(JSON.parse(request.messages[1].content).message, 'This sounds surprising?');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('invalid Nano output is an error and never falls back to punctuation heuristics', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return upstream('?');
  };
  try {
    await assert.rejects(classifyIntent(settings(), 'Shorten this.', {}), /invalid JSON/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unknown Nano intents and classifier outages are surfaced without a second guess', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? upstream('{"intent":"other"}') : upstream('Nano unavailable', 500);
  };
  try {
    await assert.rejects(classifyIntent(settings(), 'What does this mean?', {}), /unknown intent/);
    await assert.rejects(classifyIntent(settings(), 'What does this mean?', {}), /Nano unavailable/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the initial user message renders safe Markdown instead of literal asterisks', () => {
  const html = renderRequest({ request: { text: 'Show **bold text** and <img src=x onerror=alert(1)>' } });
  assert.match(html, /<strong>bold text<\/strong>/);
  assert.doesNotMatch(html, /\*\*bold text\*\*/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('regenerate action stays visible before and after answers are applied', () => {
  let counter = 0;
  const options = { idFactory: prefix => `${prefix}-${++counter}`, now: '2026-12-25T12:00:00.000Z' };
  const original = createArtifact('Original reply', options);
  const initialHtml = renderArtifact({ id: 'chat', artifact: original });
  assert.match(initialHtml, /data-action="regenerate"/);
  const questioned = addClarifyingQuestions(original, [{ question: 'Which audience?', quote: null, impact: 8 }], options);
  const answered = answerClarifyingQuestion(questioned, questioned.threads[0].id, 'Beginners', options);
  const pendingHtml = renderArtifact({ id: 'chat', artifact: answered });
  assert.match(pendingHtml, /Regenerate response/);
  assert.match(renderThreadCard(answered.threads[0]), /data-action="regenerate"/);
  const revised = applyRevision(answered, 'Revised for beginners', { text: 'Apply the answer' }, options);
  const appliedHtml = renderArtifact({ id: 'chat', artifact: revised });
  assert.match(appliedHtml, /data-action="regenerate"/);
  assert.match(renderThreadCard(revised.threads[0]), /data-action="regenerate"/);
  assert.equal(revised.threads[0].appliedVersion, 2);
});

test('element selection includes the exact units and complete surrounding elements', () => {
  const element = (text, parentElement = null) => {
    const value = {
      nodeType: 1,
      textContent: text,
      parentElement,
      classList: { contains: () => false },
      contains(other) {
        let current = other;
        while (current) {
          if (current === value) return true;
          current = current.parentElement;
        }
        return false;
      }
    };
    return value;
  };
  const content = element('');
  const paragraph = element('First complete sentence. Second complete sentence.', content);
  const first = element('First complete sentence.', paragraph);
  const second = element('Second complete sentence.', paragraph);
  const list = element('First bullet Second bullet', content);
  const bullet = element('First bullet', list);
  content.querySelectorAll = () => [paragraph, first, second, list, bullet];
  const sentence = selectionContextForUnits(content, [first]);
  assert.equal(sentence.quote, 'First complete sentence.');
  assert.equal(sentence.surroundingText, 'First complete sentence. Second complete sentence.');
  assert.equal(sentence.anchor, first);
  const paragraphSelection = selectionContextForUnits(content, [first, second]);
  assert.equal(paragraphSelection.quote, 'First complete sentence.\n\nSecond complete sentence.');
  assert.equal(paragraphSelection.surroundingText, 'First complete sentence. Second complete sentence.');
  const bulletSelection = selectionContextForUnits(content, [bullet]);
  assert.equal(bulletSelection.quote, 'First bullet');
  assert.equal(bulletSelection.surroundingText, 'First bullet Second bullet');
});

test('selection rails are explicit buttons attached to each selectable unit', () => {
  const originalDocument = globalThis.document;
  const prepended = [];
  const unit = {
    dataset: { selectionUnit: 'paragraph' },
    closest: () => null,
    prepend: rail => prepended.push(rail)
  };
  const content = { querySelectorAll: () => [unit] };
  globalThis.document = {
    createElement: tag => ({
      tag,
      dataset: {},
      setAttribute(name, value) { this[name] = value; }
    })
  };
  try {
    renderSelectionRails(content);
    assert.equal(prepended.length, 1);
    assert.equal(prepended[0].tag, 'button');
    assert.equal(prepended[0].type, 'button');
    assert.equal(prepended[0].dataset.action, 'select-unit');
    assert.equal(prepended[0]['aria-label'], 'Select paragraph');
    assert.equal(prepended[0].textContent, undefined);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('rail discovery excludes units inside note threads', () => {
  const visible = { closest: () => null };
  const note = { closest: selector => selector === '.thread-attachment' ? {} : null };
  const content = { querySelectorAll: () => [visible, note] };
  assert.deepEqual(selectionRailUnits(content), [visible]);
});

test('only the three highest-impact open questions stay visible', () => {
  const threads = Array.from({ length: 10 }, (_, index) => ({
    id: `question-${index + 1}`,
    status: 'open',
    impact: index + 1,
    createdAt: `2026-12-24T12:00:${String(index).padStart(2, '0')}.000Z`,
    messages: [{ intent: 'clarification' }]
  }));
  threads.push({ id: 'answered', status: 'answered', impact: 10, createdAt: '', messages: [{ intent: 'clarification' }] });
  const { visible, remaining } = splitOpenQuestions(threads);
  assert.deepEqual(visible.map(thread => thread.id), ['question-10', 'question-9', 'question-8']);
  assert.equal(remaining.length, 7);
  assert.equal(remaining[0].id, 'question-7');
  assert.equal(remaining.some(thread => thread.id === 'answered'), false);
});
