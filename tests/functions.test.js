import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet, onRequestPost } from '../functions/api/mistral.js';

function payload() {
  return {
    model: 'mistral-large-latest',
    temperature: 0.2,
    maxTokens: 100,
    json: true,
    messages: [{ role: 'user', content: 'Return JSON.' }]
  };
}

function context(body, env = { MISTRAL_API_KEY: 'unit-test-key' }) {
  return {
    env,
    request: { json: async () => body }
  };
}

test('proxy refuses to run without a server-side API key', async () => {
  const response = await onRequestPost(context(payload(), {}));
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /MISTRAL_API_KEY/);
});

test('proxy validates request parameters before calling upstream', async () => {
  const response = await onRequestPost(context({ ...payload(), model: 'bad model' }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Invalid model/);
});

test('proxy forwards validated chat parameters and JSON mode', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamUrl;
  let upstreamOptions;
  globalThis.fetch = async (url, options) => {
    upstreamUrl = url;
    upstreamOptions = options;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  try {
    const response = await onRequestPost(context(payload()));
    assert.equal(response.status, 200);
    assert.equal(upstreamUrl, 'https://api.mistral.ai/v1/chat/completions');
    assert.equal(upstreamOptions.headers.Authorization, 'Bearer unit-test-key');
    const forwarded = JSON.parse(upstreamOptions.body);
    assert.equal(forwarded.max_tokens, 100);
    assert.equal(forwarded.reasoning_effort, 'low');
    assert.deepEqual(forwarded.response_format, { type: 'json_object' });
    assert.equal(JSON.stringify(await response.json()).includes('unit-test-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy does not send Large 4 reasoning settings to other models', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (url, options) => {
    forwarded = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  try {
    const response = await onRequestPost(context({ ...payload(), model: 'another-model' }));
    assert.equal(response.status, 200);
    assert.equal('reasoning_effort' in forwarded, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy rejects output budgets above the reviewed limit', async () => {
  const response = await onRequestPost(context({ ...payload(), maxTokens: 16385 }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /between 1 and 16384/);
});

test('proxy surfaces upstream failure without exposing credentials', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Model unavailable' }), { status: 404 });
  try {
    const response = await onRequestPost(context(payload()));
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.match(body.error, /Model unavailable/);
    assert.match(body.error, /may not support JSON mode/);
    assert.equal(JSON.stringify(body).includes('unit-test-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy rejects GET requests', async () => {
  const response = await onRequestGet();
  assert.equal(response.status, 405);
});
