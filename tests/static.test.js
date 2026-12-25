import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS } from '../public/core.js';
import { sanitizeSettings } from '../public/app.js';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const core = readFileSync(new URL('../public/core.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('HTML ids are unique and every static app reference resolves', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const references = [...app.matchAll(/byId\('([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
  assert.deepEqual([...new Set(references.filter(id => !ids.includes(id)))], []);
});

test('the app is a single local chat entry point', () => {
  assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css">/);
  assert.match(html, /What’s on your mind\?/);
  assert.match(html, /Write a message/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.doesNotMatch(html, /<link[^>]+href="https?:/);
  assert.doesNotMatch(html, /side-column|principles|artifact-panel|questions-panel/);
});

test('user-facing shell avoids implementation jargon and forced response shapes', () => {
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visible, /\bartifact\b|entailment|dependency|provenance|confidence|JSON|endpoint|temperature|maxTokens|recommendation|research|\bP1\b|\bdiff\b/i);
  assert.doesNotMatch(`${html}\n${app}\n${core}\n${styles}`, /\bartifact\b|recommend books|reading list|book list|\bthesis\b/gi);
});

test('editable instructions use plain language', () => {
  const prompts = `${DEFAULT_SETTINGS.replyPrompt}\n${DEFAULT_SETTINGS.sharpenPrompt}\n${DEFAULT_SETTINGS.questionPrompt}`;
  assert.doesNotMatch(prompts, /JSON|schema|dependenc|artifact|blocks?|confidence|status|endpoint|provenance/i);
  assert.match(html, /These are starting points, not guarantees/);
  assert.match(html, /Instructions for replies/);
  assert.match(html, /Instructions for Sharpen/);
});

test('saved settings from the broken default receive enough room and time', () => {
  const saved = sanitizeSettings({ ...DEFAULT_SETTINGS, maxTokens: 2400, timeoutMs: 45000 });
  assert.equal(saved.maxTokens, 4000);
  assert.equal(saved.timeoutMs, 60000);
  assert.equal(DEFAULT_SETTINGS.maxTokens, 4000);
  assert.equal(DEFAULT_SETTINGS.timeoutMs, 90000);
});

test('Sharpen errors are escaped and shown inline with their specific reason', () => {
  assert.match(app, /errorState\.message/);
  assert.match(app, /escapeHtml\(sharpenError\)/);
});

test('browser code never handles authorization headers or API keys', () => {
  assert.doesNotMatch(app, /Authorization|MISTRAL_API_KEY|apiKey/);
  assert.doesNotMatch(core, /Authorization|MISTRAL_API_KEY|apiKey/);
});

test('the chat controller imports cleanly without browser globals', async () => {
  await assert.doesNotReject(import('../public/app.js'));
});

test('Workers Builds configuration matches the dashboard and contains no secret', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.name, 'sharpen-ai');
  assert.equal(config.main, 'worker/index.js');
  assert.equal(config.assets.directory, './public');
  assert.equal(config.assets.binding, 'ASSETS');
  assert.equal(config.assets.run_worker_first, true);
  assert.deepEqual(config.previews, {});
  assert.equal(JSON.stringify(config).includes('MISTRAL_API_KEY'), false);
});

test('annotation is opt-in and touch movement cannot become a selection', () => {
  assert.match(app, /function toggleAnnotation/);
  assert.match(app, /annotationMode !== messageId/);
  assert.match(app, /dragState\.pointerType !== 'mouse'/);
  assert.match(app, /pointercancel/);
  assert.match(styles, /touch-action:\s*pan-x pan-y/);
  assert.match(html, /data-action="toggle-annotation"|Annotate/);
});

test('clarifications are ranked, collapsible, skippable, and support presets or free text', () => {
  assert.match(app, /if \(!answer\.questions\.length\) return ''/);
  assert.match(app, /clarifications\.slice\(0, 3\)/);
  assert.match(app, /Number\(b\.impact\).*Number\(a\.impact\)/);
  assert.match(app, /class="clarification-panel" open/);
  assert.match(app, /data-action="answer-question"/);
  assert.match(app, /data-action="skip-question"/);
  assert.match(app, /class="question-form"/);
  assert.match(app, /escapeHtml\(option\)/);
  assert.match(styles, /\.answer-questions:empty/);
  assert.match(styles, /\.clarification-panel > summary/);
  assert.match(core, /0 to 10 follow-up questions/);
  assert.match(core, /Sort questions by descending impact/);
});

test('reply revisions are inspected through history instead of an automatic diff', () => {
  assert.match(app, /data-action="open-history"/);
  assert.match(app, /function renderHistory/);
  assert.match(html, /id="history-dialog"/);
  assert.doesNotMatch(app, /toggle-changes|renderChanges|openChanges/);
  assert.doesNotMatch(styles, /change-before|change-after/);
});

test('Sharpen is the prominent primary reply action', () => {
  assert.match(app, /button primary sharpen-button/);
  assert.match(styles, /\.answer-actions \.sharpen-button\s*\{[^}]*min-height:\s*46px/s);
  assert.match(styles, /\.answer-actions \.sharpen-button\s*\{[^}]*background:\s*var\(--accent\)/s);
});
