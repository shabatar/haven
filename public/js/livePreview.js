// The editable preview: type, format and tick tasks straight in the rendered note.
// Each edit is turned back into Markdown for the blocks it touched only; every other block keeps its exact text.

import { h, debounce } from './util.js';
import { renderMarkdown, renderMarkdownBlocks, toggleTaskInSource } from './markdown.js';
import { joinBlocks } from './blocks.js';
import { htmlToMarkdown, nodesToMarkdown } from './htmlToMarkdown.js';
import { isStrikeKey } from './strike.js';

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function livePreview(preview, { getValue, setValue, onAddLink, onFiles, onRender = () => {} }) {
  let root = null;
  let state = null; // { split, dirty } while the preview maps onto the source
  let synced = ''; // the source as the preview last knew it
  let observer = null;
  let lastEnds = [];

  const editing = () => Boolean(root && root.contains(document.activeElement));

  function render() {
    observer?.disconnect();
    const source = getValue();
    synced = source;
    const result = renderMarkdownBlocks(source);
    if (!result) {
      // Should not happen; if the source cannot be mapped the preview is shown read-only rather than risk the text.
      state = null;
      root = renderMarkdown(source, { onToggleTask: (i, checked) => setValue(toggleTaskInSource(getValue(), i, checked)) });
      root.title = 'This note cannot be edited in the preview. Use Write.';
      preview.replaceChildren(root);
      return;
    }
    root = h('div', { class: 'markdown live', contenteditable: 'true', spellcheck: 'true', dataset: { placeholder: 'Start writing…' } }, result.nodes);
    for (const box of root.querySelectorAll('input[type=checkbox]')) {
      box.disabled = false;
      box.closest('li')?.classList.add('task-item', ...(box.checked ? ['checked'] : []));
    }
    state = { split: result.split, dirty: new WeakSet() };
    wire(root);
    preview.replaceChildren(root);
    observer = new MutationObserver(onMutations);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    onRender();
  }

  function topLevel(node) {
    while (node && node.parentNode !== root) node = node.parentNode;
    return node;
  }

  function onMutations(mutations) {
    if (!state) return;
    for (const m of mutations) {
      // A link card swapping in its fetched details, or a link's title appearing next to it, is not an edit.
      const swapped = [...m.addedNodes, ...m.removedNodes];
      if (swapped.length && swapped.every((n) => n.dataset?.md !== undefined || n.dataset?.annotation !== undefined)) continue;
      if (m.target === root) m.addedNodes.forEach((n) => state.dirty.add(n));
      else { const top = topLevel(m.target); if (top) state.dirty.add(top); }
    }
    syncSoon();
  }

  function sync() {
    if (!state || !root) return;
    if (getValue() !== synced) { render(); return; } // changed elsewhere meanwhile (an AI action, say): never overwrite it
    const seen = new Set();
    const parts = [];
    for (const node of root.childNodes) {
      const index = node.nodeType === Node.ELEMENT_NODE && node.dataset.block !== undefined ? Number(node.dataset.block) : undefined;
      const repeat = index !== undefined && seen.has(index); // the browser may copy a block's element when splitting it
      if (index !== undefined) seen.add(index);
      if (index !== undefined && !repeat && !state.dirty.has(node)) parts.push({ index });
      else parts.push({ index: repeat ? undefined : index, markdown: nodesToMarkdown(node.classList?.contains('md-block') ? node.childNodes : [node]) });
    }
    const { markdown, ends } = joinBlocks(state.split, parts);
    lastEnds = ends;
    if (markdown !== synced) { synced = markdown; setValue(markdown); }
  }
  const syncSoon = debounce(sync, 150);

  // Where in the source the caret's block ends, so the toolbar can insert a table or file right after it.
  function sourceOffsetAtCaret() {
    syncSoon.flush();
    sync();
    const node = topLevel(window.getSelection()?.anchorNode);
    const i = node ? [...root.childNodes].indexOf(node) : -1;
    return i >= 0 && lastEnds[i] !== undefined ? lastEnds[i] : getValue().length;
  }

  // True for a block whose only content is things that cannot be typed into, such as a link card.
  function onlyCards(block) {
    if (block.nodeType !== Node.ELEMENT_NODE || !block.querySelector('[contenteditable=false]')) return false;
    const rest = block.cloneNode(true);
    rest.querySelectorAll('[contenteditable=false]').forEach((n) => n.remove());
    return !rest.textContent.trim() && !rest.querySelector('img, input');
  }

  function closest(tag) {
    let n = window.getSelection()?.anchorNode;
    while (n && n !== root) { if (n.nodeName === tag) return n; n = n.parentNode; }
    return null;
  }

  const exec = (cmd, value) => { root.focus(); document.execCommand(cmd, false, value); };

  function format(kind) {
    if (!root || !state) return;
    root.focus();
    const sel = window.getSelection();
    const selected = sel?.toString() ?? '';
    switch (kind) {
      case 'bold': return exec('bold');
      case 'italic': return exec('italic');
      case 'strike': return exec('strikeThrough');
      case 'heading': return exec('formatBlock', document.queryCommandValue('formatBlock') === 'h2' ? 'p' : 'h2');
      case 'quote': return exec('formatBlock', closest('BLOCKQUOTE') ? 'p' : 'blockquote');
      case 'bullet': return exec('insertUnorderedList');
      case 'code': return exec('insertHTML', `<code>${escapeHtml(selected || 'code')}</code>`);
      case 'checklist': {
        if (!closest('LI')) exec('insertUnorderedList');
        const li = closest('LI');
        if (li && !li.querySelector(':scope > input[type=checkbox]')) {
          li.prepend(h('input', { type: 'checkbox' }), ' ');
          li.classList.add('task-item');
        }
        return undefined;
      }
      default: return undefined;
    }
  }

  async function addLink() {
    const sel = window.getSelection();
    const range = sel?.rangeCount && root.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    const url = await onAddLink();
    if (!url) return;
    root.focus();
    if (range) { sel.removeAllRanges(); sel.addRange(range); }
    if (sel && !sel.isCollapsed) exec('createLink', url);
    else exec('insertHTML', `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`);
  }

  function wire(el) {
    // Ticking a task changes the source directly.
    el.addEventListener('change', (e) => {
      const box = e.target;
      if (box.type !== 'checkbox') return;
      syncSoon.flush();
      sync();
      const index = [...el.querySelectorAll('input[type=checkbox]')].indexOf(box);
      const next = toggleTaskInSource(getValue(), index, box.checked);
      synced = next;
      setValue(next);
      render();
    });
    // Links open with ⌘-click; a plain click puts the caret in them for editing.
    el.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a || a.isContentEditable === false) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        const href = a.getAttribute('href');
        if (href.startsWith('#/')) location.hash = href.slice(1);
        else window.open(href, '_blank', 'noopener');
      }
    });
    // A block that is only a link card has nowhere to put the caret, so the browser would put it in another block.
    // Clicking beside the card starts a new paragraph right after it instead.
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('[contenteditable=false]')) return;
      const top = topLevel(e.target);
      if (!top || !onlyCards(top)) return;
      e.preventDefault();
      let p = top.nextSibling;
      if (!(p?.nodeName === 'P' && !p.textContent.trim())) { p = h('p', {}, h('br')); top.after(p); }
      el.focus();
      const range = document.createRange();
      range.setStart(p, 0);
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    el.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (isStrikeKey(e)) { e.preventDefault(); format('strike'); return; }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); addLink(); return; }
      if (e.key === 'Tab' && closest('LI')) { e.preventDefault(); exec(e.shiftKey ? 'outdent' : 'indent'); }
    });
    // Pasted content goes in as clean, rendered Markdown; files are uploaded and inserted after this block.
    el.addEventListener('paste', (e) => {
      const cd = e.clipboardData;
      e.preventDefault();
      const files = [...(cd?.files ?? [])];
      if (files.length) { onFiles(files, sourceOffsetAtCaret()); return; }
      const html = cd?.getData('text/html');
      if (html) exec('insertHTML', renderMarkdown(htmlToMarkdown(html), { cards: false }).innerHTML);
      else exec('insertText', cd?.getData('text/plain') ?? '');
    });
    el.addEventListener('focusout', () => { syncSoon.flush(); sync(); });
  }

  // The rendered element showing a place in the source, and how far down it that place is (0–1), for scrolling in step.
  function locate(offset) {
    if (!state || !root) return null;
    const { blocks } = state.split;
    let i = blocks.length - 1;
    while (i > 0 && blocks[i].start > offset) i--;
    const b = blocks[i];
    const el = b && root.querySelector(`:scope > [data-block="${i}"]`);
    if (!el) return null;
    return { el, fraction: Math.min(1, Math.max(0, (offset - b.start) / Math.max(1, b.end - b.start))) };
  }

  return {
    render, editing, format, addLink, sourceOffsetAtCaret, locate,
    outOfDate: () => getValue() !== synced,
    get active() { return Boolean(state); },
  };
}
