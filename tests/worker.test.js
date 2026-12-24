import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

function payload() {
  return {
    model: 'mistral-large-latest',
    temperature: 0.2,
    maxTokens: 100,
    json: true,
    messages: [{ role: 'user', content: 'Return JSON.' }]
  };
}

function apiRequest(method = 'GET', body) {
  return new Request('https://sharpen-ai.felix-plum.workers.dev/api/mistral', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function unusedAssets() {
  return { fetch: async () => { throw new Error('Static assets should not be called for this route.'); } };
}

test('non-API requests are served by the static asset binding', async () => {
  const request = new Request('https://sharpen-ai.felix-plum.workers.dev/');
  const assetResponse = new Response('chat', { status: 200 });
  let called = false;
  const response = await worker.fetch(request, {
    ASSETS: { fetch: async input => { called = true; assert.strictEqual(input, request); return assetResponse; } }
  });
  assert.equal(called, true);
  assert.strictEqual(response, assetResponse);
});

test('GET on the API route returns the proxy health response without assets', async () => {
  const response = await worker.fetch(apiRequest(), { ASSETS: unusedAssets() });
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: 'Use POST for Mistral requests.' });
});

test('POST without a runtime key fails inside the Worker route', async () => {
  const response = await worker.fetch(apiRequest('POST', payload()), { ASSETS: unusedAssets() });
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /MISTRAL_API_KEY/);
});

test('unsupported API methods are rejected', async () => {
  const response = await worker.fetch(apiRequest('PUT', payload()), { ASSETS: unusedAssets() });
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: 'Method not allowed.' });
});

test('valid POST requests reach Mistral through the Worker proxy', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamUrl;
  let upstreamOptions;
  globalThis.fetch = async (url, options) => {
    upstreamUrl = url;
    upstreamOptions = options;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  try {
    const response = await worker.fetch(apiRequest('POST', payload()), {
      MISTRAL_API_KEY: 'unit-test-key',
      ASSETS: unusedAssets()
    });
    assert.equal(response.status, 200);
    assert.equal(upstreamUrl, 'https://api.mistral.ai/v1/chat/completions');
    assert.equal(upstreamOptions.headers.Authorization, 'Bearer unit-test-key');
    assert.equal(JSON.parse(upstreamOptions.body).max_tokens, 100);
    assert.equal(JSON.parse(upstreamOptions.body).reasoning_effort, 'low');
    assert.equal(JSON.stringify(await response.json()).includes('unit-test-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
