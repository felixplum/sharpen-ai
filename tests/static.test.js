import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const core = readFileSync(new URL('../public/core.js', import.meta.url), 'utf8');

test('HTML ids are unique and every static app reference resolves', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const references = [...app.matchAll(/byId\('([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
  assert.deepEqual([...new Set(references.filter(id => !ids.includes(id)))], []);
});

test('static entry point uses only local deployable assets', () => {
  assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css">/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.doesNotMatch(html, /<link[^>]+href="https?:/);
  assert.doesNotMatch(html, /^\.\.\.\s*$/m);
});

test('browser code never handles authorization headers or API keys', () => {
  assert.doesNotMatch(app, /Authorization|MISTRAL_API_KEY|apiKey/);
  assert.doesNotMatch(core, /Authorization|MISTRAL_API_KEY|apiKey/);
});

test('uncertain configuration is visible in the UI', () => {
  assert.match(html, /Explicitly uncertain configuration/);
  assert.match(html, /model alias, sampling values, JSON-mode support, upstream endpoint, and prompts are heuristics/i);
  assert.match(html, /No API key is written to local storage/);
});
