import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapAnswer, createChat, exportChatMarkdown } from '../public/core.js';
import { parseMarkdownElements, renderInlineMarkdown, renderMarkdown, renderMarkdownElement } from '../public/markdown.js';
import { parseReplyContent } from '../public/app.js';

const NOW = '2026-12-24T12:00:00.000Z';

function options() {
  let counter = 0;
  return { idFactory: prefix => `${prefix}-${++counter}`, now: NOW };
}

test('Markdown parsing keeps prose, tables, lists, and code as distinct elements', () => {
  const elements = parseMarkdownElements('# Results\n\nFirst sentence. Second sentence.\n\n| Name | Value |\n| :--- | ---: |\n| A | 1 |\n\n- one\n- two\n\n```js\nconst x = 1;\n```');
  assert.deepEqual(elements.map(element => element.kind), ['heading', 'paragraph', 'table', 'list', 'code']);
  assert.equal(elements[0].level, 1);
  assert.equal(elements[4].language, 'js');
});

test('raw Markdown replies bootstrap sentence annotation and whole-element annotation targets', () => {
  const answer = bootstrapAnswer('First sentence. Second sentence.\n\n| Name | Value |\n| --- | --- |\n| A | 1 |', options());
  assert.deepEqual(answer.blocks.map(block => block.kind), ['sentence', 'sentence', 'table']);
  assert.equal(answer.blocks[0].group, answer.blocks[1].group);
  assert.equal(answer.blocks[2].group, null);
  assert.equal(answer.versions.length, 1);
});

test('tables render as readable Markdown tables with alignment and escaped content', () => {
  const html = renderMarkdownElement({ kind: 'table', text: '| Name | Value |\n| :--- | ---: |\n| <b>A</b> | 1 |' });
  assert.match(html, /<table>/);
  assert.match(html, /<th class="align-left">Name<\/th>/);
  assert.match(html, /<th class="align-right">Value<\/th>/);
  assert.match(html, /&lt;b&gt;A&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>A<\/b>/);
});

test('Markdown rendering supports common elements without allowing raw HTML or unsafe links', () => {
  const html = renderMarkdown('## Heading\n\n> Quote\n\n[safe](https://example.com/*literal*) [unsafe](javascript:alert(1))\n\n<script>alert(1)</script>');
  assert.match(html, /<h2 class="heading-block">Heading<\/h2>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /href="https:\/\/example\.com\/\*literal\*"/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.doesNotMatch(html, /<em>literal<\/em>/);
});

test('inline Markdown preserves code and formatting while escaping HTML', () => {
  const html = renderInlineMarkdown('**bold** and `const x = "<tag>";` <img src=x onerror=alert(1)>');
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>const x = &quot;&lt;tag&gt;&quot;;<\/code>/);
  assert.doesNotMatch(html, /<img/);
});

test('raw reply text is accepted while malformed JSON is still rejected', () => {
  assert.equal(parseReplyContent('A normal **Markdown** reply.'), 'A normal **Markdown** reply.');
  assert.deepEqual(parseReplyContent('{"blocks":[{"kind":"sentence","text":"Hello."}]}'), { blocks: [{ kind: 'sentence', text: 'Hello.' }] });
  assert.throws(() => parseReplyContent('{"blocks":'), /invalid JSON/);
});

test('Markdown elements survive chat export', () => {
  const chat = createChat('Compare options', options());
  const answer = bootstrapAnswer({ blocks: [
    { kind: 'table', text: '| A | B |\n| --- | --- |\n| 1 | 2 |' },
    { kind: 'heading', level: 2, text: 'Details' },
    { kind: 'code', language: 'js', text: 'const x = 1;' },
    { kind: 'quote', text: 'Quoted text' }
  ] }, options());
  chat.messages.push(answer);
  const markdown = exportChatMarkdown(chat);
  assert.match(markdown, /\| A \| B \|/);
  assert.match(markdown, /## Details/);
  assert.match(markdown, /```js\nconst x = 1;\n```/);
  assert.match(markdown, /> Quoted text/);
});
