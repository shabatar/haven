// Markdown editor: toolbar, live preview, smart paste and drag-and-drop of files.

import { h, debounce, toast, isUrl, promptDialog, readClipboard } from './util.js';
import { uploadBlob, getPreview } from './api.js';
import { markdownLink } from './markdown.js';
import { htmlToMarkdown } from './htmlToMarkdown.js';
import { sketchDialog } from './drawing.js';
import { applyStrike, strikeable } from './strike.js';
import { livePreview } from './livePreview.js';

const MODE_KEY = 'haven.editorMode';

function savedMode() {
  try { return localStorage.getItem(MODE_KEY) || 'split'; } catch { return 'split'; }
}

const LONG_PASTE = 280;

export function createMarkdownEditor({ value = '', onChange, placeholder = 'Start writing… Paste links, images or documents.', minHeight = 320, onSmartPaste = null }) {
  let mode = savedMode();
  const textarea = h('textarea', { class: 'md-input', placeholder, spellcheck: true, style: { minHeight: `${minHeight}px` } });
  textarea.value = value;
  const preview = h('div', { class: 'md-preview', style: { minHeight: `${minHeight}px` } });
  const body = h('div', { class: 'md-body' }, strikeable(textarea), preview);

  // The preview can be edited too. Its edits come back here as Markdown; typing there is never interrupted by a redraw.
  const live = livePreview(preview, {
    getValue: () => textarea.value,
    setValue: (v) => { textarea.value = v; onChange?.(v); autoGrow(); },
    onAddLink: () => promptDialog('Add link', { placeholder: 'https://…' }),
    onFiles: (files, offset) => { textarea.setSelectionRange(offset, offset); insertFiles(files); },
    onRender: () => alignPreview(),
  });
  let lastFocus = 'source';
  textarea.addEventListener('focus', () => { lastFocus = 'source'; });
  preview.addEventListener('focusin', () => { lastFocus = 'preview'; });
  const inPreview = () => mode !== 'edit' && live.active && (mode === 'preview' || lastFocus === 'preview');
  // Toolbar actions that add a whole block go into the source right after the block the caret is in.
  const atPreviewCaret = (fn) => (...args) => {
    if (inPreview()) { const at = live.sourceOffsetAtCaret(); textarea.setSelectionRange(at, at); }
    return fn(...args);
  };
  const either = (kind, fallback) => () => (inPreview() ? live.format(kind) : fallback());

  const refreshPreview = debounce(() => {
    if (!live.editing() || live.outOfDate()) live.render();
  }, 150);

  const changed = () => { onChange?.(textarea.value); if (mode !== 'edit') refreshPreview(); autoGrow(); };
  textarea.addEventListener('input', changed);

  // The body keeps its height while the text is measured, so the page never shrinks for a moment and jumps up.
  function autoGrow() {
    body.style.minHeight = `${body.offsetHeight}px`;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(minHeight, textarea.scrollHeight + 4)}px`;
    body.style.minHeight = '';
  }

  // ---- split view: the preview scrolls on its own, keeping the block being written level with the caret ----
  let caretTop = null; // the caret's distance from the top of the text box, measured when it moves
  const MIRRORED = ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth',
    'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'tabSize', 'wordSpacing'];
  function measureCaret() {
    const cs = getComputedStyle(textarea);
    const mirror = h('div', { style: { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' } });
    for (const p of MIRRORED) mirror.style[p] = cs[p];
    const mark = h('span', {}, '​');
    mirror.append(textarea.value.slice(0, textarea.selectionStart), mark);
    document.body.append(mirror);
    caretTop = mark.offsetTop;
    mirror.remove();
  }
  const splitOn = () => root.dataset.mode === 'split';
  function alignPreview({ remeasure = false } = {}) {
    if (!splitOn() || lastFocus !== 'source') return;
    if (remeasure || caretTop === null) measureCaret();
    const spot = live.locate(textarea.selectionStart);
    if (!spot) return;
    const box = preview.getBoundingClientRect();
    const r = spot.el.getBoundingClientRect();
    const inPreview = r.top - box.top + preview.scrollTop + spot.fraction * r.height;
    const caretOnScreen = textarea.getBoundingClientRect().top + caretTop;
    preview.scrollTop = inPreview - (caretOnScreen - box.top);
  }
  let alignQueued = false;
  const alignSoon = (remeasure) => {
    if (alignQueued) return;
    alignQueued = true;
    requestAnimationFrame(() => { alignQueued = false; alignPreview({ remeasure }); });
  };
  for (const ev of ['input', 'click', 'keyup', 'focus']) textarea.addEventListener(ev, () => alignSoon(true));
  // Scrolling the page moves the caret on screen; the preview follows.
  let mounted = false;
  const onScroll = (e) => {
    if (!root.isConnected) { if (mounted) document.removeEventListener('scroll', onScroll, true); return; }
    mounted = true;
    if (e.target !== preview && e.target.contains?.(root)) alignSoon(false);
  };
  document.addEventListener('scroll', onScroll, true);

  // ---- text manipulation ----
  function replaceSelection(text, { selectInner = null } = {}) {
    textarea.focus();
    const { selectionStart: s, selectionEnd: e } = textarea;
    textarea.setRangeText(text, s, e, 'end');
    if (selectInner) textarea.setSelectionRange(s + selectInner[0], s + selectInner[1]);
    changed();
  }

  function surround(before, after = before, fallback = 'text') {
    const sel = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd) || fallback;
    replaceSelection(`${before}${sel}${after}`, { selectInner: [before.length, before.length + sel.length] });
  }

  function prefixLines(prefix) {
    const v = textarea.value;
    const start = v.lastIndexOf('\n', textarea.selectionStart - 1) + 1;
    const endIdx = v.indexOf('\n', textarea.selectionEnd);
    const end = endIdx === -1 ? v.length : endIdx;
    const lines = v.slice(start, end).split('\n').map((l, i) => typeof prefix === 'function' ? prefix(l, i) : prefix + l);
    textarea.setSelectionRange(start, end);
    replaceSelection(lines.join('\n'));
  }

  // Blocks get a blank line before them so they never merge into a preceding list or paragraph.
  function insertBlock(text) {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const lead = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    replaceSelection(`${lead}${text}\n`);
  }

  function insertAtCursor(text) { replaceSelection(text); }

  // ---- attachments ----
  async function insertFiles(files) {
    for (const file of files) {
      const placeholder = `⏳ Uploading ${file.name || 'file'}…`;
      insertBlock(placeholder);
      try {
        const { id } = await uploadBlob(file);
        const name = (file.name || 'image').replace(/[[\]]/g, '');
        const md = file.type.startsWith('image/') ? `![${name}](/api/blob/${id})` : `[📎 ${name}](/api/blob/${id})`;
        textarea.value = textarea.value.replace(placeholder, () => md);
      } catch (err) {
        textarea.value = textarea.value.replace(`${placeholder}\n`, () => '');
        toast(`Upload failed: ${err.message}`, { error: true });
      }
      changed();
    }
  }

  async function insertLinks(urls) {
    for (const url of urls) {
      const token = `[⏳ ${url}](${url})`;
      insertBlock(token);
      try {
        const preview = await getPreview(url);
        textarea.value = textarea.value.replace(token, () => markdownLink(preview.title, url));
      } catch {
        textarea.value = textarea.value.replace(token, () => markdownLink(url, url));
      }
      changed();
    }
  }

  textarea.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    const files = [...(cd?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      insertFiles(files);
      return;
    }
    const text = cd?.getData('text/plain') ?? '';
    const lines = text.trim().split(/\s*\n\s*/).filter(Boolean);
    if (lines.length && lines.every(isUrl)) {
      e.preventDefault();
      const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
      if (selected && lines.length === 1) replaceSelection(markdownLink(selected, lines[0]));
      else insertLinks(lines);
      return;
    }
    const html = cd?.getData('text/html');
    if (html && /<(p|h\d|ul|ol|li|table|strong|b|em|s|del|strike|a|blockquote|pre)\b|line-through/i.test(html)) {
      e.preventDefault();
      const md = htmlToMarkdown(html);
      const start = textarea.selectionStart;
      replaceSelection(md);
      offerSmartPaste(start, md);
      return;
    }
    // Long plain text is pasted natively (so ⌘Z still works), then the AI is offered.
    if (text.length >= LONG_PASTE || text.split('\n').length >= 6) offerSmartPaste(textarea.selectionStart, text.replace(/\r\n?/g, '\n'));
  });

  // After a long plain paste, offer to let the AI place or tidy it instead (the paste is taken back).
  function offerSmartPaste(start, pasted) {
    if (!onSmartPaste || pasted.length < LONG_PASTE / 2) return;
    toast('✨ Want the AI to sort or tidy what you pasted?', { timeout: 7000, action: 'Smart paste', onAction: () => {
      if (textarea.value.slice(start, start + pasted.length) === pasted) {
        textarea.setRangeText('', start, start + pasted.length, 'start');
        changed();
      }
      onSmartPaste(pasted);
    } });
  }

  // Passes the pending read so the dialog opens at once, even while the browser asks for clipboard permission.
  function smartPasteFromClipboard() {
    onSmartPaste(readClipboard());
  }

  body.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); body.classList.add('drop-hover'); } });
  body.addEventListener('dragleave', () => body.classList.remove('drop-hover'));
  body.addEventListener('drop', (e) => {
    body.classList.remove('drop-hover');
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    insertFiles([...e.dataTransfer.files]);
  });

  // Keyboard: formatting shortcuts and list continuation.
  textarea.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); surround('**'); return; }
    if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); surround('*'); return; }
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); addLink(); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'v' && onSmartPaste) { e.preventDefault(); smartPasteFromClipboard(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      prefixLines(e.shiftKey ? (l) => l.replace(/^ {1,2}/, '') : (l) => `  ${l}`);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      const v = textarea.value;
      const lineStart = v.lastIndexOf('\n', textarea.selectionStart - 1) + 1;
      const line = v.slice(lineStart, textarea.selectionStart);
      const m = line.match(/^(\s*)([-*+] \[[ x]\] |[-*+] |(\d+)\. |> )/i);
      if (!m) return;
      e.preventDefault();
      if (line.trim() === m[2].trim()) {
        // Empty list item: end the list.
        textarea.setSelectionRange(lineStart, textarea.selectionStart);
        replaceSelection('');
        return;
      }
      let marker = m[2];
      if (m[3]) marker = `${Number(m[3]) + 1}. `;
      if (/\[x\]/i.test(marker)) marker = marker.replace(/\[x\]/i, '[ ]');
      replaceSelection(`\n${m[1]}${marker}`);
    }
  });

  async function addLink() {
    const { selectionStart, selectionEnd } = textarea;
    const sel = textarea.value.slice(selectionStart, selectionEnd);
    const url = await promptDialog('Add link', { placeholder: 'https://…' });
    textarea.setSelectionRange(selectionStart, selectionEnd);
    if (!url) return;
    let title = sel;
    if (!title) {
      try { title = (await getPreview(url)).title; } catch { title = url; }
    }
    replaceSelection(markdownLink(title, url));
  }

  // ---- toolbar ----
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { insertFiles([...e.target.files]); e.target.value = ''; } });
  const imageInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { insertFiles([...e.target.files]); e.target.value = ''; } });

  // Pressing a button keeps the caret where it was, in the text or in the preview.
  const tb = (label, title, onclick) => h('button', { class: 'tb-btn', title, type: 'button', onclick, onmousedown: (e) => e.preventDefault() }, label);
  const modeBtns = ['edit', 'split', 'preview'].map((m) => h('button', { class: 'seg-btn', type: 'button', dataset: { mode: m }, onclick: () => setMode(m) },
    { edit: 'Write', split: 'Split', preview: 'Preview' }[m]));
  modeBtns[2].title = 'Preview: you can type and format here too';

  const toolbar = h('div', { class: 'md-toolbar' },
    h('div', { class: 'tb-group' },
      tb(h('b', {}, 'B'), 'Bold (⌘B)', either('bold', () => surround('**'))),
      tb(h('i', {}, 'I'), 'Italic (⌘I)', either('italic', () => surround('*'))),
      tb(h('s', {}, 'S'), 'Strikethrough (⌘⇧X): the selection, or the whole line', either('strike', () => applyStrike(textarea))),
      tb('H', 'Heading', either('heading', () => prefixLines((l) => (l.startsWith('#') ? `#${l}` : `## ${l}`)))),
      tb('•', 'Bullet list', either('bullet', () => prefixLines('- '))),
      tb('☑', 'Checklist', either('checklist', () => prefixLines('- [ ] '))),
      tb('❝', 'Quote', either('quote', () => prefixLines('> '))),
      tb('</>', 'Code', either('code', () => (textarea.value.slice(textarea.selectionStart, textarea.selectionEnd).includes('\n') ? surround('```\n', '\n```', 'code') : surround('`', '`', 'code')))),
      tb('🔗', 'Link (⌘K) — or just paste a URL', () => (inPreview() ? live.addLink() : addLink())),
      tb('▦', 'Table', atPreviewCaret(() => insertBlock('| Column | Column |\n| --- | --- |\n|  |  |')))),
    h('div', { class: 'tb-group' },
      tb('🖼️', 'Insert image', atPreviewCaret(() => imageInput.click())),
      tb('📎', 'Attach file', atPreviewCaret(() => fileInput.click())),
      tb('✏️', 'Sketch / handwriting', async () => {
        const at = inPreview() ? live.sourceOffsetAtCaret() : null;
        const blob = await sketchDialog();
        if (at !== null) textarea.setSelectionRange(at, at);
        if (blob) insertFiles([new File([blob], 'Sketch.png', { type: 'image/png' })]);
      }),
      onSmartPaste && tb('✨', 'Smart paste (⌘⇧V): let the local AI sort pasted content into sections or tidy it up', smartPasteFromClipboard)),
    h('div', { class: 'seg' }, modeBtns),
    fileInput, imageInput);

  const root = h('div', { class: 'md-editor' }, toolbar, body);
  // The split preview sticks just under the toolbar, which can wrap onto more lines.
  new ResizeObserver(() => root.style.setProperty('--md-toolbar-h', `${toolbar.offsetHeight}px`)).observe(toolbar);

  // Side-by-side makes no sense on a phone: "split" falls back to writing there.
  const narrow = window.matchMedia('(max-width: 860px)');
  function setMode(m) {
    mode = m;
    try { localStorage.setItem(MODE_KEY, m); } catch { /* not critical */ }
    if (narrow.matches && m === 'split') m = 'edit';
    root.dataset.mode = m;
    modeBtns.forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
    if (m !== 'edit') refreshPreview.flush();
    if (m !== 'preview') requestAnimationFrame(autoGrow);
  }
  setMode(mode);

  return {
    el: root,
    getValue: () => textarea.value,
    setValue: (v) => { textarea.value = v; changed(); },
    insert: (text) => insertBlock(text),
    insertAtCursor,
    focus: () => textarea.focus(),
  };
}
