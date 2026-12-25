import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntent } from '../public/app.js';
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
    const intent = await classifyIntent(settings(), 'Could you shorten this?', { quote: 'A long passage' });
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
