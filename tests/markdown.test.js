import test from 'node:test';
import assert from 'node:assert/strict';
import { exportChatMarkdown } from '../public/core/export.js';
import { createArtifact, createChat } from '../public/core/model.js';
import { parseMarkdownElements, renderInlineMarkdown, renderMarkdown, renderMarkdownElement } from '../public/markdown.js';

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

test('plain Markdown replies expose sentence, paragraph, and table selection units', () => {
  const content = 'First sentence. Second sentence.\n\n| Name | Value |\n| --- | --- |\n| A | 1 |';
  const artifact = createArtifact(content, options());
  const html = renderMarkdown(artifact.content);
  assert.equal(artifact.content, content);
  assert.match(html, /<table>/);
  assert.match(html, /data-selection-unit="paragraph"/);
  assert.match(html, /data-selection-unit="table"/);
  assert.equal([...html.matchAll(/data-selection-unit="sentence"/g)].length, 2);
});

test('formatted paragraphs keep inline Markdown intact and select as a whole', () => {
  const html = renderMarkdown('This is **bold text**. Another sentence.');
  assert.match(html, /<p data-selection-unit="paragraph">This is <strong>bold text<\/strong>. Another sentence.<\/p>/);
  assert.doesNotMatch(html, /data-selection-unit="sentence"/);
  assert.doesNotMatch(html, /\*\*bold text\*\*/);
  const spanning = renderMarkdown('**Bold first. Bold second** and `code. span`');
  assert.match(spanning, /<strong>Bold first. Bold second<\/strong>/);
  assert.match(spanning, /<code>code. span<\/code>/);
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
  assert.match(html, /<h2 class="heading-block" data-selection-unit="heading">Heading<\/h2>/);
  assert.match(html, /<blockquote data-selection-unit="quote">/);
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

test('Markdown elements survive chat export', () => {
  const chat = createChat('Compare options', options());
  chat.artifact = createArtifact('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## Details\n\n```js\nconst x = 1;\n```\n\n> Quoted text', options());
  const markdown = exportChatMarkdown(chat);
  assert.match(markdown, /\| A \| B \|/);
  assert.match(markdown, /## Details/);
  assert.match(markdown, /```js\nconst x = 1;\n```/);
  assert.match(markdown, /> Quoted text/);
});
