import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntent, renderRequest, requestClarifyingQuestions, selectionSurroundingText, splitOpenQuestions } from '../public/app.js';
import { DEFAULT_SETTINGS, INTENT_MODEL } from '../public/core.js';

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
    assert.equal(requests[0].temperature, 0);
    assert.equal(requests[0].maxTokens, 1024);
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

test('selection context includes the complete containing elements', () => {
  const content = { nodeType: 1, parentElement: null, childNodes: [], children: [] };
  const first = { nodeType: 1, parentElement: content, textContent: 'First complete paragraph', classList: { contains: () => false } };
  const second = { nodeType: 1, parentElement: content, textContent: 'Second complete paragraph', classList: { contains: () => false } };
  content.children = [first, second];
  content.childNodes = [first, second];
  const firstText = { nodeType: 3, parentElement: first };
  const secondText = { nodeType: 3, parentElement: second };
  assert.equal(selectionSurroundingText({ startContainer: firstText, startOffset: 2, endContainer: firstText, endOffset: 5 }, content), 'First complete paragraph');
  assert.equal(selectionSurroundingText({ startContainer: firstText, startOffset: 0, endContainer: secondText, endOffset: 4 }, content), 'First complete paragraph\n\nSecond complete paragraph');
  assert.equal(selectionSurroundingText({ startContainer: content, startOffset: 0, endContainer: content, endOffset: 2 }, content), 'First complete paragraph\n\nSecond complete paragraph');
});

test('proactive questions use the main model with a bounded structured request', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = JSON.parse(options.body);
    return upstream(JSON.stringify({ questions: [
      { question: 'Lower impact?', quote: null, impact: 3 },
      { question: 'Higher impact?', quote: 'Passage', impact: 9 }
    ] }));
  };
  try {
    const questions = await requestClarifyingQuestions(settings(), { request: 'Request', content: 'Reply', existingQuestions: [] });
    assert.deepEqual(questions.map(question => question.question), ['Higher impact?', 'Lower impact?']);
    assert.equal(request.model, DEFAULT_SETTINGS.model);
    assert.equal(request.json, true);
    assert.equal(request.maxTokens, 2000);
    assert.match(request.messages[0].content, /0 to 10 questions/);
    assert.equal(JSON.parse(request.messages[1].content).currentReply, 'Reply');
  } finally {
    globalThis.fetch = originalFetch;
  }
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

test('an empty initial question result is retried once with a stronger instruction', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return upstream(requests.length === 1 ? '{"questions":[]}' : '{"questions":[{"question":"Who is this for?","quote":null,"impact":8}]}');
  };
  try {
    const questions = await requestClarifyingQuestions(settings(), { request: 'Request', content: 'Reply', initial: true, existingQuestions: [] });
    assert.equal(questions.length, 1);
    assert.equal(questions[0].question, 'Who is this for?');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].messages.length, 4);
    assert.equal(requests[1].messages[2].content, '{"questions":[]}');
    assert.match(requests[1].messages.at(-1).content, /at least one high-impact clarifying question/);
    assert.match(requests[0].messages[0].content, /Return 1 to 10 questions/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('two empty initial question results fail visibly instead of returning silence', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return upstream('{"questions":[]}');
  };
  try {
    await assert.rejects(requestClarifyingQuestions(settings(), { request: 'Request', content: 'Reply', initial: true, existingQuestions: [] }), /No clarifying questions were generated/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an empty revision question result is allowed without a retry', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return upstream('{"questions":[]}');
  };
  try {
    const questions = await requestClarifyingQuestions(settings(), { request: 'Request', content: 'Reply', initial: false, existingQuestions: [] });
    assert.deepEqual(questions, []);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
