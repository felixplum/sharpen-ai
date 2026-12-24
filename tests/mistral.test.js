import test from 'node:test';
import assert from 'node:assert/strict';
import { extractMessageContent } from '../public/mistral.js';

test('extracts final text without exposing thinking chunks', () => {
  const data = {
    choices: [{
      finish_reason: 'stop',
      message: {
        content: [
          { type: 'thinking', thinking: [{ type: 'text', text: 'private reasoning' }] },
          { type: 'text', text: '{"blocks":[{"kind":"sentence","text":"A complete answer."}]}' }
        ]
      }
    }]
  };
  assert.equal(extractMessageContent(data), '{"blocks":[{"kind":"sentence","text":"A complete answer."}]}');
});

test('reports the confirmed thinking-only token exhaustion as a truncated reply', () => {
  const data = {
    choices: [{
      finish_reason: 'length',
      message: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'planning' }] }] }
    }],
    usage: {
      prompt_tokens: 285,
      completion_tokens: 2400,
      total_tokens: 2685,
      completion_tokens_details: { reasoning_tokens: 2399 }
    }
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
  const data = { choices: [{ finish_reason: 'stop', message: { content: '{"blocks":[]}' } }] };
  assert.equal(extractMessageContent(data), '{"blocks":[]}');
});
