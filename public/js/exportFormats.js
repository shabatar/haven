// Turning items into Markdown and plain text for export. No DOM, so it can be tested directly.

const BLOB_URL = String.raw`\/api\/blob\/b_[a-f0-9]{32}`;

const escapeTitle = (text) => String(text).replace(/([\\`*_[\]<>])/g, '\\$1');

// `heading` is the display title; `drawingImage` may supply a sharper image than the stored thumbnail.
export function itemMarkdown(item, heading, { drawingImage = null } = {}) {
  const lines = [`# ${escapeTitle(heading)}`, ''];
  const meta = [
    item.date && `*Date:* ${item.date}`,
    item.place && `*Place:* ${item.place}`,
    item.mood && `*Mood:* ${item.mood}`,
    item.participants && `*Participants:* ${item.participants}`,
    item.url && `*Link:* ${item.url}`,
    item.subject && `*Subject:* ${item.subject}`,
    item.fileName && `*File:* ${item.fileName}`,
    item.tags?.length && `*Tags:* ${item.tags.map((t) => `#${t}`).join(' ')}`,
  ].filter(Boolean);
  if (meta.length) lines.push(...meta, '');
  if (item.preview?.description) lines.push(`> ${item.preview.description}`, '');
  if (item.type === 'photo' && item.blobId) lines.push(`![${escapeTitle(item.caption ?? '')}](/api/blob/${item.blobId})`, '');
  else if (item.caption) lines.push(item.caption, '');
  for (const photo of item.photos ?? []) lines.push(`![${escapeTitle(photo.name ?? '')}](/api/blob/${photo.blobId})`, '');
  if (item.type === 'drawing') {
    const src = drawingImage?.(item) ?? item.thumb;
    if (src) lines.push(`![${escapeTitle(heading)}](${src})`, '');
  }
  if (item.aiDescription) lines.push(`*AI description:* ${item.aiDescription}`, '');
  if (item.tasks?.length) lines.push(...item.tasks.map((t) => `- [${t.done ? 'x' : ' '}] ${t.text}${t.due ? ` (due ${t.due})` : ''}`), '');
  if (item.body) lines.push(item.body);
  return lines.join('\n').trimEnd();
}

// For text that leaves the vault without its attachments: their addresses mean nothing outside Haven.
export function withoutAttachments(markdown) {
  return markdown
    .replace(new RegExp(String.raw`!\[([^\]]*)\]\((?:${BLOB_URL}|data:image\/[^)\s]+)\)`, 'g'), (_, alt) => (alt ? `[Image: ${alt}]` : '[Image]'))
    .replace(new RegExp(String.raw`\[([^\]]*)\]\((?:${BLOB_URL}|#\/item\/[^)\s]+)\)`, 'g'), '$1');
}

export const isExternalLink = (href) => /^(https?:|mailto:)/i.test(String(href ?? ''));

// Flattens marked's inline tokens to runs: { text, bold, italic, strike, code, href } or { br } or { image }.
export function inlineRuns(tokens = [], marks = {}) {
  const out = [];
  for (const t of tokens) {
    if (t.type === 'strong') out.push(...inlineRuns(t.tokens, { ...marks, bold: true }));
    else if (t.type === 'em') out.push(...inlineRuns(t.tokens, { ...marks, italic: true }));
    else if (t.type === 'del') out.push(...inlineRuns(t.tokens, { ...marks, strike: true }));
    else if (t.type === 'link') out.push(...inlineRuns(t.tokens, isExternalLink(t.href) ? { ...marks, href: t.href } : marks));
    else if (t.type === 'codespan') out.push({ ...marks, code: true, text: t.text });
    else if (t.type === 'br') out.push({ br: true });
    else if (t.type === 'image') out.push({ image: { href: t.href, alt: t.text ?? '' } });
    else if (t.type === 'html') {
      if (/^<br\s*\/?>$/i.test(t.text.trim())) out.push({ br: true });
      // other inline HTML tags carry no text of their own
    } else if (t.tokens?.length) out.push(...inlineRuns(t.tokens, marks));
    else if (t.type !== 'checkbox' && t.text) out.push({ ...marks, text: t.text });
  }
  return out;
}

function runsToText(runs) {
  let text = '';
  let struck = false;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    // Plain text has no strikethrough. The markers stay, or deleted words would read as current ones.
    if (Boolean(run.strike) !== struck) { text += '~~'; struck = !struck; }
    if (run.br) text += '\n';
    else if (run.image) text += run.image.alt ? `[Image: ${run.image.alt}]` : '[Image]';
    else {
      text += run.text;
      // A link's address goes after its last piece of text, unless the text is the address.
      if (run.href && runs[i + 1]?.href !== run.href && run.text !== run.href && run.href !== `mailto:${run.text}`) text += ` (${run.href})`;
    }
  }
  return struck ? `${text}~~` : text;
}

const inlineText = (tokens) => runsToText(inlineRuns(tokens));
const stripHtml = (html) => html.replace(/<[^>]*>/g, '').trim();

function listToText(list, indent) {
  return list.items.map((item, i) => {
    const marker = item.task ? `[${item.checked ? 'x' : ' '}]` : list.ordered ? `${(Number(list.start) || 1) + i}.` : '-';
    const lead = `${indent}${marker} `;
    const inner = (item.tokens ?? []).map((t) => (t.type === 'list' ? listToText(t, `${indent}  `) : blockToText(t))).filter(Boolean);
    return lead + inner.join('\n').replace(/\n(?!\s*(?:[-\d[]))/g, `\n${' '.repeat(lead.length)}`);
  }).join('\n');
}

function blockToText(t) {
  switch (t.type) {
    case 'space': return '';
    case 'hr': return '---';
    case 'code': return t.text;
    case 'html': return stripHtml(t.text);
    case 'list': return listToText(t, '');
    case 'blockquote': return tokensToText(t.tokens).split('\n').map((l) => `> ${l}`).join('\n');
    case 'table': return [t.header, ...t.rows].map((row) => row.map((cell) => inlineText(cell.tokens)).join('\t')).join('\n');
    default: return t.tokens ? inlineText(t.tokens) : t.text ?? '';
  }
}

export function tokensToText(tokens) {
  return tokens.map(blockToText).filter(Boolean).join('\n\n');
}

// A file name that is safe on every system; never empty.
export function safeFileName(name) {
  // eslint-disable-next-line no-control-regex
  return String(name ?? '').replace(/[/\\?%*:|"<>\x00-\x1f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120) || 'Haven export';
}
