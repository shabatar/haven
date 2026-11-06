// Markdown rendering with sanitisation and rich link-preview cards.

import { marked } from '/vendor/marked.esm.js';
import DOMPurify from '/vendor/purify.es.mjs';
import { h, safeHref } from './util.js';
import { getPreview } from './api.js';
import { splitBlocks } from './blocks.js';

marked.setOptions({ gfm: true, breaks: true });

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && node.getAttribute('href') && !node.getAttribute('href').startsWith('#')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (node.tagName === 'INPUT' && node.getAttribute('type') === 'checkbox') node.setAttribute('disabled', '');
});

const sanitize = (html) => DOMPurify.sanitize(html, { ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'form'] });

export function renderMarkdown(md, { cards = true, onToggleTask = null } = {}) {
  const container = h('div', { class: 'markdown', html: sanitize(marked.parse(md || '')) });
  if (cards) upgradeLinkCards(container);
  if (onToggleTask) {
    container.querySelectorAll('input[type=checkbox]').forEach((box, index) => {
      box.disabled = false;
      box.closest('li')?.classList.add('task-item', ...(box.checked ? ['checked'] : []));
      box.addEventListener('change', () => onToggleTask(index, box.checked));
    });
  }
  return container;
}

export const markdownTokens = (md) => marked.lexer(md || '');

// One element per top-level block, each tagged with its index, for the editable preview. Null if the source cannot be mapped.
export function renderMarkdownBlocks(md) {
  const source = md || '';
  const tokens = marked.lexer(source);
  const split = splitBlocks(source, tokens);
  if (!split) return null;
  const nodes = split.blocks.map((block, i) => {
    const el = h('div', { class: 'md-block', dataset: { block: String(i) }, html: sanitize(marked.parser([block.token])) });
    // A paragraph that is just a link shows as a card. It cannot be typed into, and stands for the paragraph's own text.
    if (block.token.type === 'paragraph') {
      upgradeLinkCards(el, (card) => { card.contentEditable = 'false'; card.dataset.md = source.slice(block.start, block.end).trim(); });
    }
    return el;
  });
  return { split, nodes };
}

// Flips the n-th Markdown task marker ("- [ ]" / "- [x]") in the source, skipping fenced code blocks.
export function toggleTaskInSource(md, index, checked) {
  let n = -1;
  let inFence = false;
  return md.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) return line;
    const m = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/);
    if (!m) return line;
    n++;
    return n === index ? `${m[1]}[${checked ? 'x' : ' '}]${line.slice(m[0].length)}` : line;
  }).join('\n');
}

// A paragraph that holds nothing but one external link becomes a preview card.
function upgradeLinkCards(container, decorate = () => {}) {
  for (const p of container.querySelectorAll('p')) {
    const links = p.querySelectorAll('a');
    if (links.length !== 1 || p.textContent.trim() !== links[0].textContent.trim()) continue;
    const href = links[0].getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(href)) continue;
    const card = linkCard({ url: href, title: links[0].textContent });
    decorate(card);
    p.replaceWith(card);
    getPreview(href).then((preview) => {
      const full = linkCard({ ...preview, url: href });
      decorate(full);
      card.replaceWith(full);
    }).catch(() => {});
  }
}

export function linkCard(preview, { compact = false } = {}) {
  const host = safeHost(preview.finalUrl || preview.url);
  return h('a', { class: `link-card${compact ? ' compact' : ''}`, href: safeHref(preview.url), target: '_blank', rel: 'noopener noreferrer' },
    preview.image && h('img', { class: 'link-card-img', src: `/api/blob/${preview.image}`, alt: '', loading: 'lazy' }),
    h('div', { class: 'link-card-body' },
      h('div', { class: 'link-card-title' }, preview.title || preview.url),
      preview.description && h('div', { class: 'link-card-desc' }, preview.description),
      h('div', { class: 'link-card-site' }, `🔗 ${preview.siteName || host}`)));
}

function safeHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

export function markdownLink(title, url) {
  const safeTitle = String(title || url).replace(/[[\]]/g, (c) => `\\${c}`).replace(/\s+/g, ' ').trim();
  return `[${safeTitle}](${url.replace(/\)/g, '%29').replace(/ /g, '%20')})`;
}
