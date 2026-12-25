import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, INTENT_MODEL } from '../public/core.js';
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
  assert.doesNotMatch(app, /settings-max-tokens/);
  assert.match(app, /requestMistralContent/);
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

test('left rail buttons select units and keep the input open', () => {
  assert.match(app, /renderSelectionRails\(document\.querySelector/);
  assert.match(app, /rail\.dataset\.action = 'select-unit'/);
  assert.match(app, /action === 'select-unit'/);
  assert.match(app, /handleSelectionOutsidePointerDown/);
  assert.match(app, /addEventListener\('contextmenu'/);
  assert.match(app, /window\.addEventListener\('scroll', repositionSelectionPopover/);
  assert.match(app, /popover\.contains\(document\.activeElement\)/);
  assert.match(app, /focus\(\{ preventScroll: true \}\)/);
  assert.match(styles, /\.selection-rail\s*\{/);
  assert.match(styles, /\.selection-rail::before/);
  assert.doesNotMatch(app, /selectionchange|annotationMode|toggleAnnotation|dragSelection|handleSelectionPointer|finishSelectionDrag|shouldStartElementDrag|suppressSelectionClick/);
  assert.doesNotMatch(app, /window\.addEventListener\('scroll', hideSelectionPopover/);
  assert.doesNotMatch(html, /selection-bar|toggle-annotation|data-preset|Done annotating/);
  assert.doesNotMatch(app, /contextmenu[\s\S]{0,180}preventDefault/);
});

test('one current reply is revised in place and older versions stay in history', () => {
  assert.match(app, /applyRevision\(/);
  assert.match(app, /artifactVersions\(/);
  assert.match(app, /data-action="open-history"/);
  assert.match(html, /id="history-dialog"/);
  assert.doesNotMatch(app, /toggle-changes|renderChanges|openChanges|sharpen-button/);
  assert.doesNotMatch(styles, /change-before|change-after/);
});

test('question conversations sit behind small toggleable note markers', () => {
  assert.match(app, /thread-marker/);
  assert.match(app, /data-action="toggle-thread"/);
  assert.match(app, /openThreads/);
  assert.match(app, /addQuestionToThread/);
  assert.match(styles, /\.thread-card\s*\{/);
  assert.match(styles, /\.thread-marker\s*\{/);
});

test('regeneration is always available and never blocked by pending-answer state', () => {
  assert.match(app, /data-action="regenerate"/);
  assert.match(app, /Regenerate response/);
  assert.match(app, /action === 'regenerate'/);
  assert.match(app, /regenerateArtifact/);
  assert.match(app, /thread-regenerate/);
  assert.match(styles, /\.thread-regenerate\s*\{/);
  assert.match(core, /thread\.appliedVersion = after\.version/);
  assert.doesNotMatch(app, /Answer a clarifying question first/);
  assert.doesNotMatch(app, /Regenerate with answers/);
});

test('intent comes from Nano structured output rather than composer heuristics', () => {
  assert.equal(INTENT_MODEL, 'mistral-5-nano');
  assert.match(app, /model: INTENT_MODEL/);
  assert.match(app, /maxTokens: 256/);
  assert.match(app, /reasoningEffort: 'low'/);
  assert.match(app, /json: true/);
  assert.match(core, /export function createIntentMessages/);
  assert.match(core, /export function parseIntent/);
  assert.doesNotMatch(app, /classifyComposer|classifyNote|\?\s*\\s\*\$\//);
});

test('the composer has a compact empty height and resets after sending', () => {
  assert.match(styles, /\.composer textarea\s*\{[^}]*height:\s*44px/s);
  assert.match(styles, /\.composer textarea\s*\{[^}]*max-height:\s*120px/s);
  assert.match(app, /function resetComposerHeight/);
  assert.match(app, /if \(!byId\('composer-input'\)\.value\) resetComposerHeight\(\)/);
  assert.doesNotMatch(app, /scrollHeight, 160/);
});

test('element selection sends the surrounding element as explicit context', () => {
  assert.match(app, /export function selectionContextForUnits/);
  assert.match(app, /selectionContextForUnits\(content, \[unit\]\)/);
  assert.match(app, /pendingSelection = selection/);
  assert.match(core, /surroundingText: cleanText\(context\.surroundingText\)/);
});

test('replies and clarifying questions arrive together in one validated response', () => {
  assert.match(app, /parseGeneratedResponse/);
  assert.match(app, /createReplyMessages\(settings, chat\.request\.text\), \{ json: true \}/);
  assert.match(app, /existingQuestions: questionContext/);
  assert.match(app, /addClarifyingQuestions/);
  assert.match(app, /answerClarifyingQuestion/);
  assert.match(app, /open-question/);
  assert.match(core, /export function parseGeneratedResponse/);
  assert.match(core, /"reply":string,"questions"/);
  assert.match(core, /slice\(0, 10\)/);
  assert.match(app, /open\.slice\(0, 3\)/);
  assert.match(app, /open\.slice\(3\)/);
  assert.match(styles, /\.thread-marker\.open-question/);
  assert.match(styles, /\.question-more\s*\{/);
  assert.doesNotMatch(app, /requestClarifyingQuestions|refreshClarifyingQuestions|createClarifyingQuestionMessages/);
  assert.doesNotMatch(core, /createClarifyingQuestionMessages/);
});
