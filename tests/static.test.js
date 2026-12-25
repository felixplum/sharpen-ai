import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, INTENT_MODEL } from '../public/core/constants.js';
import { sanitizeSettings } from '../public/store.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const files = readdirSync(publicDir, { recursive: true }).map(name => join(publicDir, name));
const read = path => readFileSync(path, 'utf8');
const js = files.filter(path => path.endsWith('.js')).map(read).join('\n');
const css = files.filter(path => path.endsWith('.css')).map(read).join('\n');
const html = read(join(publicDir, 'index.html'));

test('HTML ids are unique and every static app reference resolves', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const references = [...js.matchAll(/byId\('([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
  assert.deepEqual([...new Set(references.filter(id => !ids.includes(id)))], []);
});

test('the app is a single local entry point with no remote assets', () => {
  assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css">/);
  assert.match(html, /What’s on your mind\?/);
  assert.match(html, /Write a message/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.doesNotMatch(html, /<link[^>]+href="https?:/);
});

test('editable instructions use plain language and avoid response schemas', () => {
  const prompts = `${DEFAULT_SETTINGS.replyPrompt}\n${DEFAULT_SETTINGS.revisePrompt}\n${DEFAULT_SETTINGS.questionPrompt}\n${DEFAULT_SETTINGS.clarificationPrompt}`;
  assert.doesNotMatch(prompts, /JSON|schema|dependenc|artifact|blocks?|confidence|status|endpoint|provenance/i);
  assert.match(DEFAULT_SETTINGS.revisePrompt, /Stay as close as possible/);
  assert.match(html, /These are starting points, not guarantees/);
  assert.match(html, /Instructions for replies/);
  assert.match(html, /Instructions for revisions/);
  assert.match(html, /Instructions for clarifying questions/);
});

test('response length is automatic and saved overrides are ignored', () => {
  const saved = sanitizeSettings({ ...DEFAULT_SETTINGS, maxTokens: 12000, timeoutMs: 45000 });
  assert.equal(saved.maxTokens, DEFAULT_SETTINGS.maxTokens);
  assert.equal(saved.timeoutMs, 60000);
  assert.equal(DEFAULT_SETTINGS.maxTokens, 4000);
  assert.equal(DEFAULT_SETTINGS.timeoutMs, 90000);
  assert.doesNotMatch(html, /settings-max-tokens|<label>Response length/);
  assert.doesNotMatch(js, /settings-max-tokens/);
  assert.match(js, /requestMistralContent/);
});

test('browser code never handles authorization headers or API keys', () => {
  assert.doesNotMatch(js, /Authorization|MISTRAL_API_KEY|apiKey/);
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

test('left rail buttons select units and keep the input open', () => {
  assert.match(js, /renderSelectionRails\(document\.querySelector/);
  assert.match(js, /rail\.dataset\.action = 'select-unit'/);
  assert.match(js, /action === 'select-unit'/);
  assert.match(js, /handleSelectionOutsidePointerDown/);
  assert.match(js, /addEventListener\('contextmenu'/);
  assert.match(js, /window\.addEventListener\('scroll', repositionSelectionPopover/);
  assert.match(js, /popover\.contains\(document\.activeElement\)/);
  assert.match(js, /focus\(\{ preventScroll: true \}\)/);
  assert.match(css, /\.selection-rail\s*\{/);
  assert.match(css, /\.selection-rail::before/);
  assert.doesNotMatch(js, /selectionchange|annotationMode|toggleAnnotation|dragSelection|handleSelectionPointer|finishSelectionDrag|shouldStartElementDrag|suppressSelectionClick/);
  assert.doesNotMatch(js, /window\.addEventListener\('scroll', hideSelectionPopover/);
  assert.doesNotMatch(html, /selection-bar|toggle-annotation|data-preset|Done annotating/);
  assert.doesNotMatch(js, /contextmenu[\s\S]{0,180}preventDefault/);
});

test('one current reply is revised in place and older versions stay in history', () => {
  assert.match(js, /applyRevision\(/);
  assert.match(js, /artifactVersions\(/);
  assert.match(js, /data-action="open-history"/);
  assert.match(html, /id="history-dialog"/);
  assert.doesNotMatch(js, /toggle-changes|renderChanges|openChanges|sharpen-button/);
  assert.doesNotMatch(css, /change-before|change-after/);
});

test('question conversations sit behind small toggleable note markers', () => {
  assert.match(js, /thread-marker/);
  assert.match(js, /data-action="toggle-thread"/);
  assert.match(js, /openThreads/);
  assert.match(js, /addQuestionToThread/);
  assert.match(css, /\.thread-card\s*\{/);
  assert.match(css, /\.thread-marker\s*\{/);
});

test('regeneration is always available and never blocked by pending-answer state', () => {
  assert.match(js, /data-action="regenerate"/);
  assert.match(js, /Regenerate response/);
  assert.match(js, /action === 'regenerate'/);
  assert.match(js, /regenerateArtifact/);
  assert.match(js, /thread-regenerate/);
  assert.match(css, /\.thread-regenerate\s*\{/);
  assert.match(js, /thread\.appliedVersion = after\.version/);
  assert.doesNotMatch(js, /Answer a clarifying question first/);
  assert.doesNotMatch(js, /Regenerate with answers/);
});

test('intent comes from Nano structured output rather than composer heuristics', () => {
  assert.equal(INTENT_MODEL, 'mistral-5-nano');
  assert.match(js, /model: INTENT_MODEL/);
  assert.match(js, /maxTokens: 256/);
  assert.match(js, /reasoningEffort: 'low'/);
  assert.match(js, /json: true/);
  assert.match(js, /export function createIntentMessages/);
  assert.match(js, /export function parseIntent/);
  assert.doesNotMatch(js, /classifyComposer|classifyNote|\?\s*\\s\*\$\//);
});

test('the composer has a compact empty height and resets after sending', () => {
  assert.match(css, /\.composer textarea\s*\{[^}]*height:\s*44px/s);
  assert.match(css, /\.composer textarea\s*\{[^}]*max-height:\s*120px/s);
  assert.match(js, /function resetComposerHeight/);
  assert.match(js, /if \(!byId\('composer-input'\)\.value\) resetComposerHeight\(\)/);
  assert.doesNotMatch(js, /scrollHeight, 160/);
});

test('element selection sends the surrounding element as explicit context', () => {
  assert.match(js, /export function selectionContextForUnits/);
  assert.match(js, /selectionContextForUnits\(content, \[unit\]\)/);
  assert.match(js, /pendingSelection = selection/);
  assert.match(js, /surroundingText: cleanText\(context\.surroundingText\)/);
});

test('replies and clarifying questions arrive together in one validated response', () => {
  assert.match(js, /parseGeneratedResponse/);
  assert.match(js, /createReplyMessages\(store\.settings, chat\.request\.text\), \{ json: true \}/);
  assert.match(js, /existingQuestions: questionContext/);
  assert.match(js, /addClarifyingQuestions/);
  assert.match(js, /answerClarifyingQuestion/);
  assert.match(js, /open-question/);
  assert.match(js, /export function parseGeneratedResponse/);
  assert.match(js, /"reply":string,"questions"/);
  assert.match(js, /slice\(0, 10\)/);
  assert.match(js, /open\.slice\(0, 3\)/);
  assert.match(js, /open\.slice\(3\)/);
  assert.match(css, /\.thread-marker\.open-question/);
  assert.match(css, /\.question-more\s*\{/);
  assert.doesNotMatch(js, /requestClarifyingQuestions|refreshClarifyingQuestions|createClarifyingQuestionMessages/);
});
