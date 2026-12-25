import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMessageContent, parseJsonContent, requestMistral, requestMistralContent } from '../public/mistral.js';

test('extracts final text without exposing thinking chunks', () => {
  const data = {
    choices: [{
      finish_reason: 'stop',
      message: {
        content: [
          { type: 'thinking', thinking: [{ type: 'text', text: 'private reasoning' }] },
          { type: 'text', text: 'A complete answer.' }
        ]
      }
    }]
  };
  assert.equal(extractMessageContent(data), 'A complete answer.');
});

test('reports token exhaustion as a truncated reply', () => {
  const data = {
    choices: [{
      finish_reason: 'length',
      message: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'planning' }] }] }
    }]
  };
  assert.throws(() => extractMessageContent(data), /ran out of room before it finished/);
});

test('reports a thinking-only response with no final answer as empty', () => {
  const data = {
    choices: [{
      finish_reason: 'stop',
      message: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'planning' }] }] }
    }]
  };
  assert.throws(() => extractMessageContent(data), /reply came back empty/);
});

test('continues to accept plain string content', () => {
  const data = { choices: [{ finish_reason: 'stop', message: { content: 'A complete answer.' } }] };
  assert.equal(extractMessageContent(data), 'A complete answer.');
});

test('request options override the main model for small structured calls', async () => {
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"intent":"question"}' } }] }), { status: 200 });
  };
  try {
    await requestMistral({ model: 'main-model', temperature: 0.7, maxTokens: 4000, timeoutMs: 1000, apiRoute: '/api/mistral' }, [{ role: 'user', content: 'Classify' }], {
      model: 'mistral-5-nano',
      temperature: 1,
      maxTokens: 256,
      reasoningEffort: 'low',
      json: true,
      timeoutMs: 1000
    });
    assert.equal(body.model, 'mistral-5-nano');
    assert.equal(body.temperature, 1);
    assert.equal(body.maxTokens, 256);
    assert.equal(body.reasoningEffort, 'low');
    assert.equal(body.json, true);
    assert.deepEqual(parseJsonContent('{"intent":"question"}'), { intent: 'question' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('requests without an override do not enable JSON mode', async () => {
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Plain Markdown' } }] }), { status: 200 });
  };
  try {
    await requestMistral({ model: 'main-model', temperature: 0.2, maxTokens: 4000, timeoutMs: 1000, apiRoute: '/api/mistral' }, [{ role: 'user', content: 'Reply' }]);
    assert.equal(body.model, 'main-model');
    assert.equal(body.json, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser network failures are reported without the raw Failed to fetch error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    await assert.rejects(
      requestMistral({ model: 'main-model', temperature: 0.2, maxTokens: 4000, timeoutMs: 1000, apiRoute: '/api/mistral' }, [{ role: 'user', content: 'Reply' }]),
      error => {
        assert.match(error.message, /Could not reach the Mistral service/);
        assert.doesNotMatch(error.message, /Failed to fetch/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a browser TypeError caused by the timeout is reported as a timeout', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new TypeError('Failed to fetch')), { once: true });
  });
  try {
    await assert.rejects(
      requestMistral({ model: 'main-model', temperature: 0.2, maxTokens: 4000, timeoutMs: 10, apiRoute: '/api/mistral' }, [{ role: 'user', content: 'Reply' }]),
      /Mistral request timed out/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('truncated replies automatically retry with a larger token budget', async () => {
  const originalFetch = globalThis.fetch;
  const budgets = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    budgets.push(body.maxTokens);
    const truncated = budgets.length === 1;
    return new Response(JSON.stringify({
      choices: [{ finish_reason: truncated ? 'length' : 'stop', message: { content: truncated ? '' : 'Complete reply' } }]
    }), { status: 200 });
  };
  try {
    const content = await requestMistralContent(
      { model: 'main-model', temperature: 0.2, maxTokens: 1000, timeoutMs: 1000, apiRoute: '/api/mistral' },
      [{ role: 'user', content: 'Reply' }],
      { maxTokenCap: 4000 }
    );
    assert.equal(content, 'Complete reply');
    assert.deepEqual(budgets, [1000, 2000]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('automatic expansion stops at the reviewed token cap', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }), { status: 200 });
  };
  try {
    await assert.rejects(
      requestMistralContent(
        { model: 'main-model', temperature: 0.2, maxTokens: 1000, timeoutMs: 1000, apiRoute: '/api/mistral' },
        [{ role: 'user', content: 'Reply' }],
        { maxTokenCap: 1000 }
      ),
      /automatic length limit/
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
