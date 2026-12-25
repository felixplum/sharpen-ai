export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function safeHref(value) {
  const href = String(value ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  if (!/^(https?:\/\/|mailto:)/i.test(href) || /[\s<>"'`\x00-\x1F]/.test(href)) return null;
  return escapeHtml(href);
}

export function renderInlineMarkdown(value) {
  const codeSpans = [];
  const links = [];
  let text = escapeHtml(value);
  text = text.replace(/`([^`\n]+)`/g, (match, code) => {
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, href) => {
    const safe = safeHref(href);
    if (!safe) return label;
    links.push(`<a href="${safe}" target="_blank" rel="noreferrer noopener">${label}</a>`);
    return `\u0001${links.length - 1}\u0001`;
  });
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
  return text
    .replace(/\u0000(\d+)\u0000/g, (match, index) => codeSpans[Number(index)] || '')
    .replace(/\u0001(\d+)\u0001/g, (match, index) => links[Number(index)] || '');
}

function sourceLines(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
}

function isTableDelimiter(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function isListLine(line) {
  return /^\s*(?:[-+*]|\d+[.)])\s+/.test(line);
}

function isBlockStart(lines, index) {
  const line = lines[index] || '';
  return !line.trim() || /^\s*```/.test(line) || /^\s*#{1,6}\s+/.test(line) || /^\s*>/.test(line) || isListLine(line)
    || /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)
    || index + 1 < lines.length && line.includes('|') && isTableDelimiter(lines[index + 1]);
}

export function parseMarkdownElements(value) {
  const lines = sourceLines(value);
  const elements = [];
  let index = 0;
  while (index < lines.length) {
    if (!lines[index].trim()) {
      index += 1;
      continue;
    }
    const fence = lines[index].match(/^\s*```([^\s`]*)/);
    if (fence) {
      const code = [];
      const language = fence[1];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      elements.push({ kind: 'code', text: code.join('\n'), language });
      continue;
    }
    const heading = lines[index].match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      elements.push({ kind: 'heading', text: heading[2], level: heading[1].length });
      index += 1;
      continue;
    }
    if (index + 1 < lines.length && lines[index].includes('|') && isTableDelimiter(lines[index + 1])) {
      const table = [lines[index], lines[index + 1]];
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        table.push(lines[index]);
        index += 1;
      }
      elements.push({ kind: 'table', text: table.join('\n') });
      continue;
    }
    if (isListLine(lines[index])) {
      const list = [];
      while (index < lines.length && (isListLine(lines[index]) || lines[index] && /^\s+\S/.test(lines[index]) && list.length)) {
        list.push(lines[index]);
        index += 1;
      }
      elements.push({ kind: 'list', text: list.join('\n') });
      continue;
    }
    if (/^\s*>/.test(lines[index])) {
      const quote = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      elements.push({ kind: 'quote', text: quote.join('\n') });
      continue;
    }
    if (/^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(lines[index])) {
      elements.push({ kind: 'markdown', text: '---' });
      index += 1;
      continue;
    }
    const paragraph = [lines[index]];
    index += 1;
    while (index < lines.length && !isBlockStart(lines, index)) {
      paragraph.push(lines[index]);
      index += 1;
    }
    elements.push({ kind: 'paragraph', text: paragraph.join('\n') });
  }
  return elements;
}

function renderTable(value) {
  const rows = sourceLines(value).filter(line => line.trim());
  if (rows.length < 2 || !isTableDelimiter(rows[1])) return `<p data-selection-unit="paragraph">${renderParagraph(value)}</p>`;
  const headers = splitTableRow(rows[0]);
  const alignments = splitTableRow(rows[1]).map(cell => cell.endsWith(':') && cell.startsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : '');
  const cell = (tag, text, index) => `<${tag}${alignments[index] ? ` class="align-${alignments[index]}"` : ''}>${renderInlineMarkdown(text)}</${tag}>`;
  const head = headers.map((text, index) => cell('th', text, index)).join('');
  const body = rows.slice(2).map(row => `<tr>${splitTableRow(row).map((text, index) => cell('td', text, index)).join('')}</tr>`).join('');
  return `<div class="table-scroll" data-selection-unit="table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderList(value) {
  const lines = sourceLines(value).filter(line => line.trim());
  const ordered = /^\s*\d+[.)]\s+/.test(lines[0] || '');
  const items = lines.map(line => {
    const match = line.match(/^\s*(?:[-+*]|\d+[.)])\s+(.*)$/);
    return `<li data-selection-unit="bullet">${renderInlineMarkdown(match ? match[1] : line.trim())}</li>`;
  }).join('');
  const tag = ordered ? 'ol' : 'ul';
  return `<${tag}>${items}</${tag}>`;
}

function renderCode(value, language = '') {
  const safeLanguage = /^[a-zA-Z0-9_-]+$/.test(language) ? ` class="language-${language}"` : '';
  return `<pre data-selection-unit="code"><code${safeLanguage}>${escapeHtml(value)}</code></pre>`;
}

function renderQuote(value) {
  return `<blockquote data-selection-unit="quote">${String(value ?? '').split('\n').map(line => `<p>${renderInlineMarkdown(line)}</p>`).join('')}</blockquote>`;
}

function renderParagraph(value) {
  const text = String(value ?? '');
  if (/[*_`\[]/.test(text)) return renderInlineMarkdown(text).replace(/\n/g, '<br>');
  const parts = text.split(/(?<=[.!?])\s+/).filter(part => part.trim());
  return parts.map(part => `<span data-selection-unit="sentence">${renderInlineMarkdown(part).replace(/\n/g, '<br>')}</span>`).join(' ');
}

export function renderMarkdownElement(block) {
  const text = String(block?.text ?? '');
  switch (block?.kind) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(block.level) || 3));
      return `<h${level} class="heading-block" data-selection-unit="heading">${renderInlineMarkdown(text)}</h${level}>`;
    }
    case 'list': return renderList(text);
    case 'table': return renderTable(text);
    case 'code': return renderCode(text, block.language);
    case 'quote': return renderQuote(text);
    case 'bullet': return `<ul><li data-selection-unit="bullet">${renderInlineMarkdown(text)}</li></ul>`;
    case 'markdown': return renderMarkdown(text);
    case 'sentence':
    case 'paragraph':
    case 'prose':
    default: return `<p data-selection-unit="paragraph">${renderParagraph(text)}</p>`;
  }
}

export function renderMarkdown(value) {
  return parseMarkdownElements(value).map(element => {
    if (element.kind === 'markdown' && element.text === '---') return '<hr>';
    return renderMarkdownElement(element);
  }).join('');
}
