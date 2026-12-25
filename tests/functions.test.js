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
    assert.equal(forwarded.temperature, 0.2);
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

test('proxy surfaces the exact upstream failure without exposing credentials', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Model unavailable' }), { status: 404 });
  try {
    const response = await onRequestPost(context(payload()));
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.error, 'Mistral API error: Model unavailable');
    assert.equal(JSON.stringify(body).includes('unit-test-key'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy forwards low reasoning effort for Nano classification', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (url, options) => {
    forwarded = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"intent":"question"}' } }] }), { status: 200 });
  };
  try {
    const response = await onRequestPost(context({ ...payload(), model: 'mistral-5-nano', temperature: 1, reasoningEffort: 'low' }));
    assert.equal(response.status, 200);
    assert.equal(forwarded.reasoning_effort, 'low');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy rejects unsupported reasoning effort values', async () => {
  const response = await onRequestPost(context({ ...payload(), reasoningEffort: 'high' }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Only low reasoning effort/);
});

test('proxy omits rejected sampling temperatures for Mistral 5 models', async () => {
  const originalFetch = globalThis.fetch;
  const forwarded = [];
  globalThis.fetch = async (url, options) => {
    forwarded.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  try {
    for (const model of ['mistral-5-nano', 'mistral-5-0-nano', 'mistral-5-flash', 'mistral-5-0-flash']) {
      const response = await onRequestPost(context({ ...payload(), model, temperature: 0 }));
      assert.equal(response.status, 200);
    }
    assert.equal(forwarded.length, 4);
    for (const request of forwarded) {
      assert.equal('temperature' in request, false);
      assert.equal('reasoning_effort' in request, false);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy accepts a request with no temperature', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (url, options) => {
    forwarded = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  const body = { ...payload(), model: 'mistral-5-nano' };
  delete body.temperature;
  try {
    const response = await onRequestPost(context(body));
    assert.equal(response.status, 200);
    assert.equal('temperature' in forwarded, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy reports an aborted upstream TypeError as a timeout', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new TypeError('Failed to fetch')), { once: true });
  });
  try {
    const response = await onRequestPost(context(payload(), { MISTRAL_API_KEY: 'unit-test-key', MISTRAL_TIMEOUT_MS: '1000' }));
    assert.equal(response.status, 504);
    assert.equal((await response.json()).error, 'Mistral API request timed out.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy rejects GET requests', async () => {
  const response = await onRequestGet();
  assert.equal(response.status, 405);
});
