// Export one or more items: copy to the clipboard, or save as PDF, Word, plain text or Markdown.
// Several items become one document, each starting on a new page.

import { h, popupMenu, toast } from './util.js';
import { itemTitle, rawTitle } from './model.js';
import { markdownTokens, renderMarkdown } from './markdown.js';
import { exportImage } from './drawing.js';
import { itemMarkdown, safeFileName, tokensToText, withoutAttachments } from './exportFormats.js';
import { buildDocx } from './docx.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const drawingImage = (item) => (item.drawing ? exportImage(item.drawing) : null);
const fullMarkdown = (item) => itemMarkdown(item, rawTitle(item), { drawingImage });
const textMarkdown = (item) => withoutAttachments(itemMarkdown(item, rawTitle(item)));

const combinedMarkdown = (items) => items.map(textMarkdown).join('\n\n---\n\n');
const combinedText = (items) => items.map((item) => tokensToText(markdownTokens(textMarkdown(item)))).join('\n\n\n');

function fileBase(items) {
  return safeFileName(items.length === 1 ? itemTitle(items[0]) : `Haven export (${items.length} items)`);
}

export function saveFile(name, blob) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---- clipboard ------------------------------------------------------------------------------

async function copyRich(items) {
  const html = items.map((item) => renderMarkdown(textMarkdown(item), { cards: false }).innerHTML).join('<hr>');
  const text = combinedText(items);
  if (typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(text);
  await navigator.clipboard.write([new ClipboardItem({
    'text/html': new Blob([html], { type: 'text/html' }),
    'text/plain': new Blob([text], { type: 'text/plain' }),
  })]);
}

// ---- PDF ------------------------------------------------------------------------------------

function imagesLoaded(root) {
  return Promise.all([...root.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  }))));
}

// Renders the items into a print-only layer. Links to attachments and other items would be dead on paper.
async function withPrintLayer(items, title, print) {
  const pages = items.map((item) => h('section', { class: 'print-page' }, renderMarkdown(fullMarkdown(item), { cards: false })));
  const layer = h('div', { id: 'print-root' }, pages);
  layer.querySelectorAll('a').forEach((a) => {
    if (!/^(https?:|mailto:)/i.test(a.getAttribute('href') ?? '')) a.replaceWith(...a.childNodes);
  });
  layer.querySelectorAll('img').forEach((img) => img.removeAttribute('loading'));
  const pageTitle = document.title;
  document.body.append(layer);
  document.body.classList.add('printing');
  document.title = title;
  try {
    await imagesLoaded(layer);
    await print();
  } finally {
    document.title = pageTitle;
    document.body.classList.remove('printing');
    layer.remove(); // holds decrypted content
  }
}

async function exportPdf(items) {
  const name = fileBase(items);
  const desktop = window.havenDesktop;
  if (desktop?.savePdf) {
    await withPrintLayer(items, name, async () => {
      const result = await desktop.savePdf(name);
      if (!result.ok) throw new Error(result.error);
      toast(`Saved ${result.name} to Downloads`, { action: 'Show in Finder', onAction: () => desktop.reveal(result.path) });
    });
    return;
  }
  // The browser's print dialog has "Save as PDF" and suggests the page title as the file name.
  await withPrintLayer(items, name, () => new Promise((resolve) => {
    window.addEventListener('afterprint', resolve, { once: true });
    window.print();
  }));
}

// ---- Word -----------------------------------------------------------------------------------

function decodeDataUrl(url) {
  const [head, data] = url.split(',');
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: head.slice(5).split(';')[0] });
}

// Word only takes some image formats here, so anything other than PNG or JPEG is converted to PNG.
async function loadImage(src) {
  if (!/^(\/api\/blob\/|data:image\/)/.test(src)) return null;
  const blob = src.startsWith('data:') ? decodeDataUrl(src) : await fetch(src).then((r) => {
    if (!r.ok) throw new Error('Image not found');
    return r.blob();
  });
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  try {
    if (['image/png', 'image/jpeg'].includes(blob.type)) {
      return { type: blob.type === 'image/png' ? 'png' : 'jpeg', width, height, bytes: new Uint8Array(await blob.arrayBuffer()) };
    }
    const canvas = h('canvas', { width, height });
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return { type: 'png', width, height, bytes: new Uint8Array(await png.arrayBuffer()) };
  } finally {
    bitmap.close();
  }
}

async function exportDocx(items) {
  const bytes = await buildDocx(items.map((item) => markdownTokens(fullMarkdown(item))), { loadImage });
  saveFile(`${fileBase(items)}.docx`, new Blob([bytes], { type: DOCX_MIME }));
}

// ---- menu -----------------------------------------------------------------------------------

async function run(action, success) {
  try {
    await action();
    if (success) toast(success);
  } catch (err) {
    toast(`Could not export: ${err.message}`, { error: true });
  }
}

export function exportMenu(anchor, items) {
  const many = items.length > 1 ? ` ${items.length} items` : '';
  popupMenu(anchor, [
    { icon: '📋', label: `Copy${many} to clipboard`, onClick: () => run(() => copyRich(items), 'Copied') },
    { icon: 'Ⓜ️', label: `Copy${many} as Markdown`, onClick: () => run(() => navigator.clipboard.writeText(combinedMarkdown(items)), 'Copied as Markdown') },
    '-',
    { icon: '📕', label: 'PDF (.pdf)', onClick: () => run(() => exportPdf(items)) },
    { icon: '📘', label: 'Word (.docx)', onClick: () => run(() => exportDocx(items)) },
    { icon: '📄', label: 'Plain text (.txt)', onClick: () => run(() => saveFile(`${fileBase(items)}.txt`, new Blob([combinedText(items)], { type: 'text/plain' }))) },
    { icon: '📝', label: 'Markdown (.md)', onClick: () => run(() => saveFile(`${fileBase(items)}.md`, new Blob([combinedMarkdown(items)], { type: 'text/markdown' }))) },
  ]);
}
