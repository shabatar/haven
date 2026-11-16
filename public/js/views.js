// List-style pages: home dashboard, folders, smart views, search, trash.

import { h, toast, popupMenu, confirmDialog, promptDialog, modal, relTime, fmtDate, todayISO, isUrl, uid, fmtBytes, refreshView, readClipboard, safeHref } from './util.js';
import { store } from './store.js';
import { blobUrl, getPreview, semanticSearch } from './api.js';
import { TYPES, AREAS, MODULES, TEMPLATE_CATEGORIES, newItem, newFolder, itemTitle, rawTitle, itemThumb, itemSearchText, allTasks, moduleOn } from './model.js';
import { trashItem, importFiles, openLightbox, docIcon, folderOptions, taskEntry } from './items.js';
import { organiseInbox } from './ai.js';
import { smartPaste } from './smartpaste.js';
import { parseTaskInput, describeDue } from './dates.js';
import { semanticThreshold } from './palette.js';
import { useTemplate, generateTemplate } from './templates.js';
import { plainStrike, strikeNodes, strikeable } from './strike.js';
import { exportMenu } from './exporter.js';
import { collectLinks } from './linkIndex.js';
import { prettyUrl } from './prettyUrl.js';

// ---- multi-select ------------------------------------------------------------------------------
// Click the ✓ on a card (or ⌘/Shift-click) to select; once anything is selected, clicks toggle selection.

const selection = new Set();
let bulkBar = null;

const cardsOnPage = () => [...document.querySelectorAll('.item-card')];

export function clearSelection() {
  selection.clear();
  renderBulkBar();
}

function toggleSelect(id) {
  selection.has(id) ? selection.delete(id) : selection.add(id);
  document.querySelectorAll(`.item-card[data-id="${CSS.escape(id)}"]`).forEach((c) => c.classList.toggle('selected', selection.has(id)));
  document.body.classList.toggle('selecting', selection.size > 0);
  renderBulkBar();
}

function renderBulkBar() {
  document.body.classList.toggle('selecting', selection.size > 0);
  if (!selection.size) { bulkBar?.remove(); bulkBar = null; return; }
  const items = [...selection].map((id) => store.get(id)).filter(Boolean);
  const done = (msg) => { toast(msg); clearSelection(); };
  const cards = cardsOnPage();
  const bar = h('div', { class: 'bulk-bar' },
    h('span', { class: 'bulk-count' }, `${items.length} selected`),
    cards.some((c) => !selection.has(c.dataset.id)) && h('button', { class: 'link-btn', onclick: () => { cards.forEach((c) => { selection.add(c.dataset.id); c.classList.add('selected'); }); renderBulkBar(); } }, 'Select all'),
    h('button', { class: 'btn small', onclick: () => {
      const select = h('select', { class: 'select' }, folderOptions(null));
      modal({ title: `Move ${items.length} item${items.length > 1 ? 's' : ''}`, body: select, actions: [{ label: 'Cancel' }, { label: 'Move', primary: true, onClick: (close) => {
        const target = store.get(select.value);
        for (const i of items) { i.folderId = target.id; if (!i.area && target.area) i.area = target.area; store.save(i); }
        close();
        done(`Moved to ${target.name}`);
      } }] });
    } }, '📁 Move'),
    h('button', { class: 'btn small', onclick: (e) => popupMenu(e.currentTarget, [
      ...Object.entries(AREAS).map(([k, a]) => ({ icon: a.icon, label: a.label, onClick: () => { items.forEach((i) => { i.area = k; store.save(i); }); done(`Set to ${a.label}`); } })),
      { icon: '∅', label: 'No area', onClick: () => { items.forEach((i) => { i.area = null; store.save(i); }); done('Area cleared'); } },
    ]) }, '🧭 Area'),
    h('button', { class: 'btn small', onclick: async () => {
      const tag = await promptDialog('Add tag', { placeholder: 'e.g. travel' });
      if (!tag) return;
      const t = tag.toLowerCase().replace(/^#/, '');
      items.forEach((i) => { i.tags = [...new Set([...(i.tags ?? []), t])]; store.save(i); });
      done(`Tagged #${t}`);
    } }, '🏷️ Tag'),
    h('button', { class: 'btn small', onclick: (e) => {
      const onPage = cards.map((c) => c.dataset.id);
      exportMenu(e.currentTarget, [...items].sort((a, b) => onPage.indexOf(a.id) - onPage.indexOf(b.id)));
    } }, '📤 Export'),
    h('button', { class: 'btn small', onclick: () => { const pin = !items.every((i) => i.pinned); items.forEach((i) => { i.pinned = pin; store.save(i); }); done(pin ? 'Pinned' : 'Unpinned'); } }, '📌 Pin'),
    h('button', { class: 'btn small danger', onclick: () => {
      const now = Date.now();
      items.forEach((i) => { i.trashedAt = now; store.save(i, { immediate: true }); });
      clearSelection();
      toast(`Moved ${items.length} to Trash`, { action: 'Undo', onAction: () => items.forEach((i) => { delete i.trashedAt; store.save(i, { immediate: true }); }) });
    } }, '🗑️'),
    h('button', { class: 'icon-btn', title: 'Clear selection (Esc)', onclick: clearSelection }, '✕'));
  if (bulkBar) bulkBar.replaceWith(bar); else document.body.append(bar);
  bulkBar = bar;
}

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selection.size && !document.querySelector('.overlay')) clearSelection(); });

// ---- creation -------------------------------------------------------------------------------

export function newMenu(anchor, folderId = 'inbox') {
  const types = Object.entries(TYPES).filter(([k, t]) => moduleOn(t.module) && !['photo', 'document'].includes(k));
  popupMenu(anchor, [
    ...types.map(([k, t]) => ({ icon: t.icon, label: t.label, onClick: () => createItem(k, folderId) })),
    '-',
    { icon: '⬆️', label: 'Upload photos or files…', onClick: () => pickFiles(folderId) },
    moduleOn('ai') && { icon: '🪄', label: 'Smart paste…', onClick: () => smartPaste({ folderId, text: readClipboard() }) },
    { icon: '📁', label: 'New folder', onClick: () => createFolder(folderId === 'inbox' ? null : folderId) },
  ]);
}

export async function createItem(type, folderId = 'inbox') {
  if (type === 'link') {
    const url = await promptDialog('Save a link', { placeholder: 'https://…', label: 'Paste a URL' });
    if (!url) return;
    return createLink(url, folderId, true);
  }
  const item = store.save(newItem(type, { folderId }), { immediate: true });
  location.hash = `#/item/${item.id}`;
  return item;
}

async function createLink(url, folderId, open) {
  const item = store.save(newItem('link', { folderId, url: url.trim() }), { immediate: true });
  if (open) location.hash = `#/item/${item.id}`;
  getPreview(item.url).then((p) => {
    item.preview = p;
    if (!item.title) item.title = p.title;
    store.save(item);
  }).catch(() => {});
  return item;
}

// Links written inside notes, each shown with its page title (fetched once it scrolls into view) and where it was found.
function foundLinksSection(entries) {
  const titleFetch = new IntersectionObserver((seen) => {
    for (const { isIntersecting, target } of seen) {
      if (!isIntersecting) continue;
      titleFetch.unobserve(target);
      getPreview(target.dataset.url).then((p) => {
        const title = p.title?.replace(/\s+/g, ' ').trim();
        if (title) { target.querySelector('.found-link-title').textContent = title; target.dataset.search += ` ${title.toLowerCase()}`; }
        if (p.siteName) target.querySelector('.found-link-host').textContent = p.siteName;
      }).catch(() => {});
    }
  }, { rootMargin: '200px' });

  const rows = entries.map(({ url, text, items }) => {
    const pretty = prettyUrl(url);
    const sources = items.slice(0, 2).map((item) => h('a', { class: 'found-link-source', href: `#/item/${item.id}`, title: `Go to “${itemTitle(item)}”` }, `${TYPES[item.type]?.icon ?? ''} ${itemTitle(item)}`));
    const row = h('div', { class: 'found-link', dataset: { url, search: [url, text, ...items.map(itemTitle)].join(' ').toLowerCase() } },
      h('a', { class: 'found-link-main', href: safeHref(url), target: '_blank', rel: 'noopener noreferrer', title: url },
        h('span', { class: 'found-link-title' }, text || pretty?.label || pretty?.site || url),
        h('span', { class: 'found-link-host' }, pretty ? (pretty.site === pretty.host ? pretty.host : `${pretty.site} · ${pretty.host}`) : linkHost(url))),
      h('div', { class: 'found-link-from' }, h('span', { class: 'muted' }, 'in'), sources,
        items.length > 2 && h('span', { class: 'muted' }, `+${items.length - 2} more`)),
      h('a', { class: 'btn small', href: safeHref(url), target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗'));
    if (!text) titleFetch.observe(row);
    return row;
  });

  const empty = h('p', { class: 'muted', hidden: true }, 'No links match.');
  const filter = h('input', { class: 'input small found-link-filter', type: 'search', placeholder: 'Filter links…', 'aria-label': 'Filter links' });
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    let shown = 0;
    for (const row of rows) { row.hidden = Boolean(q) && !row.dataset.search.includes(q); if (!row.hidden) shown++; }
    empty.hidden = shown > 0;
  });
  return h('section', { class: 'found-links' },
    h('div', { class: 'found-links-head' }, h('h2', { class: 'section-title' }, `📝 In your notes (${entries.length})`), entries.length > 8 && filter),
    h('div', { class: 'found-link-list' }, rows), empty);
}

// Links saved while offline, or whose page did not answer, get their title once it can be fetched.
function fillMissingPreviews(links) {
  for (const item of links) {
    if (item.preview || !/^https?:\/\//i.test(item.url ?? '')) continue;
    getPreview(item.url).then((p) => {
      if (item.preview || !store.get(item.id)) return;
      item.preview = p;
      if (!item.title && p.title) item.title = p.title;
      store.save(item);
    }).catch(() => {});
  }
}

function pickFiles(folderId) {
  const input = h('input', { type: 'file', multiple: true });
  input.onchange = () => importFiles([...input.files], folderId);
  input.click();
}

export async function createFolder(parentId = null) {
  const name = await promptDialog(parentId ? `New folder in “${store.get(parentId)?.name}”` : 'New folder', { placeholder: 'Folder name' });
  if (!name) return;
  const parent = store.get(parentId);
  const folder = store.save(newFolder({ name, parentId, area: parent?.area ?? null }), { immediate: true });
  location.hash = `#/folder/${folder.id}`;
}

// ---- cards -----------------------------------------------------------------------------------

function linkHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url ?? ''; }
}

function itemSubtitle(item) {
  if (item.type === 'todo') {
    const done = (item.tasks ?? []).filter((t) => t.done).length;
    return `${done}/${item.tasks?.length ?? 0} done`;
  }
  if (item.type === 'link') return [item.preview?.siteName || linkHost(item.url), item.preview?.description].filter(Boolean).join(' · ');
  if (item.type === 'document') return `${item.fileName} · ${fmtBytes(item.size)}`;
  if (item.type === 'meeting' || item.type === 'memory') return [fmtDate(item.date), item.place, item.mood].filter(Boolean).join(' · ');
  return (item.body || item.caption || item.preview?.description || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '🖼️')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*+]\s+\[[xX]\]\s*/gm, '☑ ').replace(/^\s*[-*+]\s+\[ \]\s*/gm, '☐ ')
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '').replace(/[#>*_`]/g, '')
    .split('\n').map((l) => l.trim()).filter(Boolean).join(' · ').slice(0, 160);
}

export function itemCard(item, { layout = 'grid' } = {}) {
  const thumb = itemThumb(item);
  const card = h('a', { class: `item-card ${layout}${selection.has(item.id) ? ' selected' : ''}`, href: `#/item/${item.id}`, draggable: true, dataset: { id: item.id } },
    h('button', { class: 'card-check', title: 'Select', 'aria-label': 'Select', onclick: (e) => { e.preventDefault(); e.stopPropagation(); toggleSelect(item.id); } }, '✓'),
    layout !== 'list' && thumb && h('div', { class: 'card-thumb' }, h('img', { src: thumb, alt: '', loading: 'lazy' })),
    layout !== 'list' && !thumb && item.type === 'document' && h('div', { class: 'card-thumb doc' }, docIcon(item)),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-title' }, h('span', { class: 'card-icon' }, TYPES[item.type]?.icon), h('span', {}, strikeNodes(rawTitle(item))), item.pinned && h('span', { class: 'pin' }, '📌')),
      h('div', { class: 'card-sub' }, strikeNodes(itemSubtitle(item))),
      h('div', { class: 'card-foot' },
        item.type === 'template' && h('button', { class: 'btn small', onclick: (e) => { e.preventDefault(); e.stopPropagation(); useTemplate(item); } }, 'Use'),
        item.type === 'template' && h('span', { class: 'pill' }, TEMPLATE_CATEGORIES[item.category]?.label),
        item.type === 'link' && item.url && h('button', { class: 'btn small', title: item.url, onclick: (e) => { e.preventDefault(); e.stopPropagation(); window.open(safeHref(item.url), '_blank', 'noopener'); } }, 'Open ↗'),
        item.area && h('span', { class: `pill area-${item.area}` }, AREAS[item.area]?.label),
        ...(item.tags ?? []).slice(0, 3).map((t) => h('span', { class: 'pill tag-pill' }, `#${t}`)),
        h('span', { class: 'muted small push' }, relTime(item.updatedAt)))));
  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-haven-item', item.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  card.addEventListener('click', (e) => {
    if (selection.size || e.metaKey || e.ctrlKey || e.shiftKey) { e.preventDefault(); toggleSelect(item.id); }
  });
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); itemMenu(card, item); });
  return card;
}

function itemMenu(anchor, item) {
  popupMenu(anchor, [
    { icon: '↗', label: 'Open', onClick: () => { location.hash = `#/item/${item.id}`; } },
    item.type === 'template' && { icon: '📋', label: 'Use template', onClick: () => useTemplate(item) },
    { icon: '📌', label: item.pinned ? 'Unpin' : 'Pin to Home', onClick: () => { item.pinned = !item.pinned; store.save(item); } },
    { icon: '📁', label: 'Move to…', onClick: () => moveDialog(item) },
    { icon: '📤', label: 'Export or copy…', onClick: () => exportMenu(anchor, [item]) },
    '-',
    { icon: '🗑️', label: 'Move to Trash', danger: true, onClick: () => trashItem(item) },
  ]);
}

function moveDialog(item) {
  const select = h('select', { class: 'select' }, folderOptions(item.folderId));
  modal({
    title: `Move “${itemTitle(item)}”`,
    body: select,
    actions: [{ label: 'Cancel' }, { label: 'Move', primary: true, onClick: (close) => { item.folderId = select.value; store.save(item); close(); } }],
  });
}

function itemsGrid(items, layout = 'grid') {
  if (!items.length) return null;
  return h('div', { class: `items ${layout}` }, items.map((i) => itemCard(i, { layout })));
}

function emptyState(icon, text, action) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-icon' }, icon), h('p', {}, text), action);
}

function sortItems(items, sort = 'updated') {
  const by = {
    updated: (a, b) => b.updatedAt - a.updatedAt,
    created: (a, b) => b.createdAt - a.createdAt,
    title: (a, b) => itemTitle(a).localeCompare(itemTitle(b)),
    date: (a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.updatedAt - a.updatedAt,
  }[sort];
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || by(a, b));
}

// Lets a page accept dropped files and pasted links / images / text. Returns the cleanup for the page's destroy().
function acceptDrops(el, folderId) {
  el.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); el.classList.add('drop-hover'); }
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop-hover'); });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-hover');
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    importFiles([...e.dataTransfer.files], folderId);
  });
  const onPaste = (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return;
    const files = [...(e.clipboardData?.files ?? [])];
    const text = e.clipboardData?.getData('text/plain')?.trim() ?? '';
    if (files.length) { e.preventDefault(); importFiles(files, folderId); return; }
    if (isUrl(text)) { e.preventDefault(); createLink(text, folderId, false); toast('Link saved'); return; }
    if (text) {
      e.preventDefault();
      store.save(newItem('note', { folderId, body: text }), { immediate: true });
      toast('Pasted as a new note');
    }
  };
  document.addEventListener('paste', onPaste);
  return () => document.removeEventListener('paste', onPaste);
}

// ---- home ------------------------------------------------------------------------------------

function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}

export function renderHome() {
  const capture = strikeable(h('textarea', { id: 'capture', class: 'capture-input', rows: 2, placeholder: 'Capture anything… a thought, a link, or “[] call mum fri !” for a task. Enter to save, Shift+Enter for a new line.' }));
  const detected = h('div', { class: 'capture-detected' });
  capture.addEventListener('input', () => detected.replaceChildren(captureHint(capture.value)));
  capture.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    quickCapture(capture.value);
    capture.value = '';
    detected.replaceChildren();
  });

  const today = todayISO();
  const open = allTasks().filter(({ task }) => !task.done);
  const focus = open
    .filter(({ task }) => (task.due && task.due <= today) || task.priority === 'high')
    .sort((a, b) => (a.task.due ?? '9999').localeCompare(b.task.due ?? '9999'))
    .slice(0, 10);
  const weekAhead = todayISO(7);
  const upcoming = open.filter(({ task }) => task.due > today && task.due <= weekAhead && task.priority !== 'high')
    .sort((a, b) => a.task.due.localeCompare(b.task.due)).slice(0, 6);
  const items = store.items();
  const pinned = sortItems(items.filter((i) => i.pinned));
  const recent = sortItems(items.filter((i) => !i.pinned)).slice(0, 8);
  const inboxCount = store.itemsIn('inbox').length;
  const mmdd = today.slice(5);
  const onThisDay = items.filter((i) => ['memory', 'photo'].includes(i.type) && i.date?.slice(5) === mmdd && i.date < today);

  const el = h('div', { class: 'page home' },
    h('header', { class: 'page-head' }, h('div', {},
      h('h1', {}, greeting()),
      h('p', { class: 'muted' }, new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })))),
    h('div', { class: 'capture card' }, capture, detected,
      h('div', { class: 'capture-actions' }, Object.entries(TYPES).filter(([k, t]) => moduleOn(t.module) && !['photo', 'document'].includes(k)).map(([k, t]) =>
        h('button', { class: 'chip', onclick: () => createItem(k, 'inbox') }, `${t.icon} ${t.label}`)),
        h('button', { class: 'chip', onclick: () => pickFiles('inbox') }, '⬆️ Upload'))),
    inboxCount > 0 && h('div', { class: 'banner' }, h('span', {}, `📥 ${inboxCount} item${inboxCount > 1 ? 's' : ''} in your Inbox`),
      h('a', { class: 'btn small', href: '#/folder/inbox' }, 'Open'),
      moduleOn('ai') && h('button', { class: 'btn small primary', onclick: organiseInbox }, '✨ Organise with AI')),
    h('div', { class: 'home-grid' },
      moduleOn('todos') && h('section', { class: 'card' },
        h('div', { class: 'section-head' }, h('h3', {}, '🎯 Focus today'), h('a', { href: '#/todos', class: 'muted small' }, `All tasks (${open.length}) →`)),
        focus.length ? h('div', { class: 'tasks compact' }, focus.map(({ task, list }) => taskLine(task, list))) : h('p', { class: 'muted' }, open.length ? 'Nothing urgent today. 🌤️' : 'No open tasks. Add one above with “[] …”'),
        upcoming.length > 0 && h('div', { class: 'upcoming' }, h('div', { class: 'section-label' }, 'Coming up this week'),
          h('div', { class: 'tasks compact' }, upcoming.map(({ task, list }) => taskLine(task, list))))),
      onThisDay.length > 0 && h('section', { class: 'card' }, h('div', { class: 'section-head' }, h('h3', {}, '🕰️ On this day')),
        h('div', { class: 'items grid' }, onThisDay.slice(0, 4).map((i) => itemCard(i))))),
    pinned.length > 0 && h('section', {}, h('h3', { class: 'section-title' }, '📌 Pinned'), itemsGrid(pinned)),
    h('section', {}, h('h3', { class: 'section-title' }, '🕘 Recent'), itemsGrid(recent) ?? emptyState('🌱', 'Nothing here yet. Capture your first thought above, or drop files anywhere on this page.')));
  return { el, destroy: acceptDrops(el, 'inbox') };
}

const TASK_PREFIX = /^(?:\[\s?\]|- \[ \]|todo:)\s*(.+)/is;

function captureHint(text) {
  const t = text.trim();
  if (!t) return '';
  if (isUrl(t)) return h('span', { class: 'pill' }, '🔗 Will save as a link with preview');
  const task = t.match(TASK_PREFIX);
  if (task) {
    const p = parseTaskInput(task[1]);
    return h('span', { class: 'row' }, h('span', { class: 'pill' }, `✅ Task: ${p.text}`), p.due && h('span', { class: 'pill due' }, `📅 ${describeDue(p.due)}`),
      p.priority === 'high' && h('span', { class: 'pill high' }, '⚑ High'));
  }
  return h('span', { class: 'pill' }, '📝 Will save as a note');
}

// Saves free text as a link, a task (prefix "[]") or a note. Returns a short description.
export function quickCapture(text, folderId = 'inbox') {
  text = text.trim();
  if (!text) return null;
  const folderName = store.get(folderId)?.name ?? 'Inbox';
  if (isUrl(text)) { createLink(text, folderId, false); toast(`Link saved to ${folderName}`); return 'link'; }
  const task = text.match(TASK_PREFIX);
  if (task) {
    const p = parseTaskInput(task[1].trim());
    let list = store.itemsIn(folderId).find((i) => i.type === 'todo' && i.title === 'Quick tasks');
    list ??= newItem('todo', { folderId, title: 'Quick tasks' });
    list.tasks.push({ id: uid(), text: p.text, done: false, due: p.due, priority: p.priority });
    store.save(list, { immediate: true });
    const when = p.due ? describeDue(p.due) : '';
    toast(`Task added${when ? ` for ${/^(Today|Tomorrow)$/.test(when) ? when.toLowerCase() : when}` : ''}`);
    return 'task';
  }
  const [first, ...rest] = text.split('\n');
  store.save(newItem('note', { folderId, title: rest.length ? first.slice(0, 120) : '', body: rest.length ? rest.join('\n') : text }), { immediate: true });
  toast(`Note saved to ${folderName}`);
  return 'note';
}

function taskLine(task, list) {
  const today = todayISO();
  return h('div', { class: `task${task.done ? ' done' : ''}${task.due && task.due < today && !task.done ? ' overdue' : ''}` },
    h('input', { type: 'checkbox', class: 'task-check', checked: task.done, onchange: (e) => {
      // Let the tick and strike-through register before the list re-sorts.
      const row = e.target.closest('.task');
      row.classList.toggle('done', e.target.checked);
      const set = (done) => { task.done = done; task.doneAt = done ? Date.now() : null; store.save(list); };
      setTimeout(() => {
        set(e.target.checked);
        if (task.done) toast(`Done: ${plainStrike(task.text)}`, { action: 'Undo', onAction: () => set(false) });
      }, 450);
    } }),
    h('span', { class: 'task-label' }, strikeNodes(task.text), task.priority === 'high' && h('span', { class: 'prio prio-high static' }, '⚑')),
    h('a', { class: 'task-list-link', href: `#/item/${list.id}` }, strikeNodes(rawTitle(list))),
    task.due && h('span', { class: 'pill due' }, describeDue(task.due)));
}

// ---- folder ---------------------------------------------------------------------------------

export function renderFolder(folderId) {
  const folder = store.get(folderId);
  if (!folder) return renderNotFound();
  const view = folder.view ?? 'list';
  const sort = folder.sort ?? 'updated';
  const items = sortItems(store.itemsIn(folderId), sort);
  const subfolders = store.childFolders(folderId);
  const path = store.folderPath(folderId);

  const setView = (v) => { folder.view = v; store.save(folder); };
  const el = h('div', { class: 'page folder-page' },
    h('div', { class: 'crumbs' }, path.slice(0, -1).flatMap((f) => [h('a', { href: `#/folder/${f.id}` }, `${f.icon ?? '📁'} ${f.name}`), h('span', { class: 'crumb-sep' }, '/')])),
    h('header', { class: 'page-head' },
      h('h1', { class: 'folder-title' }, h('button', { class: 'emoji-btn', title: 'Change icon', onclick: () => changeIcon(folder) }, folder.icon ?? '📁'),
        h('span', { ondblclick: () => !folder.system && renameFolder(folder) }, folder.name),
        folder.area && h('span', { class: `pill area-${folder.area}` }, AREAS[folder.area].label)),
      h('div', { class: 'head-actions' },
        folderId === 'inbox' && moduleOn('ai') && items.length > 0 && h('button', { class: 'btn', onclick: organiseInbox }, '✨ Organise Inbox'),
        h('div', { class: 'seg' }, ['list', 'grid', 'gallery'].map((v) => h('button', { class: `seg-btn${view === v ? ' active' : ''}`, title: `${v} view`, onclick: () => setView(v) }, { list: '☰', grid: '▦', gallery: '🖼' }[v]))),
        h('select', { class: 'select small', title: 'Sort', onchange: (e) => { folder.sort = e.target.value; store.save(folder); } },
          [['updated', 'Recently edited'], ['created', 'Recently created'], ['title', 'Title'], ['date', 'Date']].map(([v, l]) => h('option', { value: v, selected: sort === v }, l))),
        h('button', { class: 'btn primary', onclick: (e) => newMenu(e.currentTarget, folderId) }, '+ New'),
        h('button', { class: 'icon-btn', title: 'Folder options', onclick: (e) => folderMenu(e.currentTarget, folder) }, '⋯'))),
    subfolders.length > 0 && h('div', { class: 'subfolders' }, subfolders.map((f) => {
      const count = store.descendantFolderIds(f.id).reduce((n, id) => n + store.itemsIn(id).length, 0);
      return h('a', { class: 'subfolder', href: `#/folder/${f.id}` }, h('span', { class: 'subfolder-icon' }, f.icon ?? '📁'), h('span', {}, f.name), h('span', { class: 'muted small' }, count));
    })),
    (view === 'gallery' ? galleryOf(items) : itemsGrid(items, view)) ??
      emptyState(folder.icon ?? '📁', 'This folder is empty. Create something, or drop photos and files here.', h('button', { class: 'btn primary', onclick: (e) => newMenu(e.currentTarget, folderId) }, '+ New')));
  return { el, destroy: acceptDrops(el, folderId) };
}

function galleryOf(items) {
  if (!items.length) return null;
  const withThumb = items.filter((i) => itemThumb(i));
  const rest = items.filter((i) => !itemThumb(i));
  return h('div', {},
    h('div', { class: 'masonry' }, withThumb.map((i) => h('a', { class: 'masonry-item', href: `#/item/${i.id}`, title: itemTitle(i) }, h('img', { src: itemThumb(i), alt: '', loading: 'lazy' })))),
    rest.length > 0 && itemsGrid(rest, 'list'));
}

async function changeIcon(folder) {
  const icon = await promptDialog('Folder icon', { value: folder.icon ?? '📁', label: 'Type or paste an emoji (⌃⌘Space opens the emoji picker)' });
  if (icon) { folder.icon = [...new Intl.Segmenter().segment(icon)][0].segment; store.save(folder); }
}

async function renameFolder(folder) {
  const name = await promptDialog('Rename folder', { value: folder.name });
  if (name) { folder.name = name; store.save(folder); }
}

function folderMenu(anchor, folder) {
  popupMenu(anchor, [
    !folder.system && { icon: '✏️', label: 'Rename', onClick: () => renameFolder(folder) },
    { icon: '😀', label: 'Change icon', onClick: () => changeIcon(folder) },
    { icon: '🧭', label: 'Set life area…', onClick: () => popupMenu(anchor, [
      ...Object.entries(AREAS).map(([k, a]) => ({ icon: a.icon, label: a.label, onClick: () => { folder.area = k; store.save(folder); } })),
      { icon: '∅', label: 'None', onClick: () => { folder.area = null; store.save(folder); } },
    ]) },
    { icon: '📁', label: 'New subfolder', onClick: () => createFolder(folder.id) },
    '-',
    !folder.system && { icon: '🗑️', label: 'Delete folder', danger: true, onClick: () => deleteFolder(folder) },
  ]);
}

export async function deleteFolder(folder) {
  const ids = store.descendantFolderIds(folder.id);
  const items = ids.flatMap((id) => store.itemsIn(id));
  const ok = await confirmDialog(items.length
    ? `“${folder.name}” and its subfolders contain ${items.length} item${items.length > 1 ? 's' : ''}. They will be moved to Trash (you can restore them).`
    : `Delete the empty folder “${folder.name}”?`, { title: 'Delete folder', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  for (const item of items) { item.trashedAt = Date.now(); item.folderId = 'inbox'; store.save(item, { immediate: true }); }
  for (const id of ids.reverse()) await store.remove(id);
  location.hash = folder.parentId ? `#/folder/${folder.parentId}` : '#/home';
}

// ---- smart views ------------------------------------------------------------------------------

export function renderSmart(name) {
  if (name === 'todos') return renderTodos();
  if (name === 'gallery') return renderGallery();
  if (name === 'memories') return renderMemories();
  if (name === 'templates') return renderTemplates();
  const type = { notes: 'note', meetings: 'meeting', drawings: 'drawing', links: 'link', documents: 'document' }[name];
  if (!type) return renderNotFound();
  const mod = MODULES[TYPES[type].module];
  const items = sortItems(store.items().filter((i) => i.type === type), type === 'meeting' ? 'date' : 'updated');
  const layout = ['drawing', 'link'].includes(type) ? 'grid' : type === 'document' ? 'list' : 'grid';
  if (type === 'link') fillMissingPreviews(items);
  const found = type === 'link' ? collectLinks(store.items()) : [];
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, `${mod.icon} ${mod.label}`),
      h('div', { class: 'head-actions' },
        type === 'document'
          ? h('button', { class: 'btn primary', onclick: () => pickFiles('inbox') }, '⬆️ Upload files')
          : h('button', { class: 'btn primary', onclick: () => createItem(type, 'inbox') }, `+ New ${TYPES[type].label.toLowerCase()}`))),
    h('p', { class: 'muted page-desc' }, type === 'link'
      ? `Saved links, plus every link written in your notes and other items (${items.length} saved, ${found.length} in notes).`
      : `${mod.desc}. Showing all ${items.length} across every folder.`),
    type === 'link' && found.length > 0 && items.length > 0 && h('h2', { class: 'section-title' }, `🔖 Saved links (${items.length})`),
    itemsGrid(items, layout) ?? (type === 'link' && found.length ? null : emptyState(mod.icon, type === 'document' ? 'Drop PDFs, docs or any files here.' : `No ${mod.label.toLowerCase()} yet.`)),
    type === 'link' && found.length > 0 && foundLinksSection(found));
  return { el, destroy: type === 'document' ? acceptDrops(el, 'inbox') : undefined };
}

let templateFilter = 'all';

function renderTemplates() {
  const all = store.items().filter((i) => i.type === 'template');
  const shown = sortItems(all.filter((i) => templateFilter === 'all' || i.category === templateFilter));
  const chip = (key, label) => h('button', { class: `chip${templateFilter === key ? ' active' : ''}`, onclick: () => { templateFilter = key; refreshView(); } }, label);
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, `${MODULES.templates.icon} ${MODULES.templates.label}`),
      h('div', { class: 'head-actions' },
        moduleOn('ai') && h('button', { class: 'btn ai-btn', onclick: () => generateTemplate() }, '✨ Generate with AI'),
        h('button', { class: 'btn primary', onclick: () => createItem('template', 'inbox') }, '+ New template'))),
    h('p', { class: 'muted page-desc' }, 'Save text you reuse. Press Use to fill in the {{placeholders}} and copy the result, or find a template with ⌘K.'),
    all.length > 0 && h('div', { class: 'chips' }, chip('all', 'All'), Object.entries(TEMPLATE_CATEGORIES).map(([k, c]) => chip(k, `${c.icon} ${c.label}`))),
    itemsGrid(shown) ?? emptyState(MODULES.templates.icon, all.length ? 'No templates of this type yet.' : 'No templates yet. Save a comment or e-mail you keep rewriting.'));
  return { el };
}

const taskFilter = { area: 'all', showDone: false };

function renderTodos() {
  const today = todayISO();
  const weekAhead = todayISO(7);
  const lists = store.items().filter((i) => i.type === 'todo');
  const all = allTasks().filter(({ list }) => taskFilter.area === 'all' || (list.area ?? 'none') === taskFilter.area);
  const open = all.filter(({ task }) => !task.done);
  const groups = [
    ['⚠️ Overdue', open.filter(({ task }) => task.due && task.due < today)],
    ['📅 Today', open.filter(({ task }) => task.due === today)],
    ['🗓️ Next 7 days', open.filter(({ task }) => task.due > today && task.due <= weekAhead)],
    ['🔭 Later', open.filter(({ task }) => task.due > weekAhead)],
    ['📝 No date', open.filter(({ task }) => !task.due)],
  ];
  const done = all.filter(({ task }) => task.done).sort((a, b) => (b.task.doneAt ?? 0) - (a.task.doneAt ?? 0));

  let lastList = null;
  try { lastList = localStorage.getItem('haven.lastList'); } catch { /* not critical */ }
  const listSelect = h('select', { class: 'select small', title: 'Add to list' },
    lists.map((l) => h('option', { value: l.id, selected: l.id === lastList }, `${TYPES.todo.icon} ${itemTitle(l)}`)), h('option', { value: '__new' }, '+ New list…'));
  const entry = taskEntry({
    onAdd: async (task) => {
      let list = store.get(listSelect.value);
      if (!list) {
        const name = await promptDialog('New to-do list', { placeholder: 'e.g. Work, Groceries, Weekend' });
        if (!name) return;
        list = newItem('todo', { folderId: 'inbox', title: name, area: taskFilter.area !== 'all' && taskFilter.area !== 'none' ? taskFilter.area : null });
      }
      try { localStorage.setItem('haven.lastList', list.id); } catch { /* not critical */ }
      list.tasks.push(task);
      store.save(list, { immediate: true });
      toast(`Added to ${itemTitle(list)}${task.due ? ` · ${describeDue(task.due)}` : ''}`);
    },
  });
  entry.input.id = 'todo-entry';

  const chip = (key, label) => h('button', { class: `chip${taskFilter.area === key ? ' active' : ''}`, onclick: () => { taskFilter.area = key; refreshView(); } }, label);
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, '✅ To-dos'), h('div', { class: 'head-actions' }, h('button', { class: 'btn', onclick: () => createItem('todo', 'inbox') }, '+ New list'))),
    h('div', { class: 'chips' }, chip('all', 'All'), Object.entries(AREAS).map(([k, a]) => chip(k, `${a.icon} ${a.label}`)), chip('none', 'No area')),
    h('div', { class: 'card add-task' }, h('div', { class: 'row' }, entry.el, listSelect)),
    ...groups.filter(([, tasks]) => tasks.length).map(([label, tasks]) => h('section', { class: 'task-group' },
      h('h3', { class: 'section-title' }, label, h('span', { class: 'muted small' }, ` ${tasks.length}`)),
      h('div', { class: 'card tasks' }, tasks.map(({ task, list }) => taskLine(task, list))))),
    !open.length && emptyState('🎉', 'All clear. No open tasks here.'),
    done.length > 0 && h('section', { class: 'task-group' },
      h('button', { class: 'link-btn', onclick: () => { taskFilter.showDone = !taskFilter.showDone; refreshView(); } }, `${taskFilter.showDone ? '▾' : '▸'} Completed (${done.length})`),
      taskFilter.showDone && h('div', { class: 'card tasks' }, done.slice(0, 100).map(({ task, list }) => taskLine(task, list)))));
  return { el };
}

function galleryImages() {
  const out = [];
  for (const i of store.items()) {
    if (i.type === 'photo' && i.blobId) out.push({ blobId: i.blobId, thumb: i.thumb, date: i.date || new Date(i.createdAt).toISOString().slice(0, 10), caption: i.caption, itemId: i.id });
    if (i.type === 'memory') for (const p of i.photos ?? []) out.push({ blobId: p.blobId, thumb: p.thumb, date: i.date, caption: itemTitle(i), itemId: i.id });
  }
  return out.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

function renderGallery() {
  const images = galleryImages();
  const byMonth = new Map();
  images.forEach((img, idx) => {
    const key = (img.date ?? 'Undated').slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push({ img, idx });
  });
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, '🖼️ Gallery'),
      h('div', { class: 'head-actions' }, h('button', { class: 'btn primary', onclick: () => pickFiles(galleryFolder()) }, '⬆️ Add photos'))),
    h('p', { class: 'muted page-desc' }, 'Drop or paste photos anywhere on this page. They are encrypted before being written to disk.'),
    images.length ? [...byMonth].map(([month, entries]) => h('section', {},
      h('h3', { class: 'section-title' }, month === 'Undated' ? month : fmtDate(`${month}-01`, { month: 'long', year: 'numeric' })),
      h('div', { class: 'photo-grid' }, entries.map(({ img, idx }) => h('button', { class: 'photo-tile', title: img.caption ?? '', onclick: () => openLightbox(images, idx) },
        h('img', { src: img.thumb || blobUrl(img.blobId), alt: img.caption ?? '', loading: 'lazy' }))))))
      : emptyState('🖼️', 'No photos yet. Drop some here!'));
  return { el, destroy: acceptDrops(el, galleryFolder()) };
}

function galleryFolder() {
  const f = store.folders().find((x) => /^(memories|photos|gallery)$/i.test(x.name));
  return f?.id ?? 'inbox';
}

function renderMemories() {
  const items = store.items().filter((i) => i.type === 'memory').sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const byYear = new Map();
  for (const i of items) {
    const y = (i.date ?? '').slice(0, 4) || 'Undated';
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(i);
  }
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, '💭 Memories'),
      h('div', { class: 'head-actions' }, h('button', { class: 'btn primary', onclick: () => createItem('memory', galleryFolder()) }, '+ New memory'))),
    items.length ? [...byYear].map(([year, list]) => h('section', { class: 'timeline' },
      h('h2', { class: 'timeline-year' }, year),
      list.map((m) => h('a', { class: 'timeline-item card', href: `#/item/${m.id}` },
        h('div', { class: 'timeline-date' }, h('div', { class: 'tl-day' }, m.date ? fmtDate(m.date, { day: 'numeric' }) : '•'), h('div', { class: 'muted small' }, m.date ? fmtDate(m.date, { month: 'short' }) : '')),
        h('div', { class: 'grow' },
          h('div', { class: 'card-title' }, m.mood && h('span', {}, m.mood), h('span', {}, strikeNodes(rawTitle(m)))),
          m.place && h('div', { class: 'muted small' }, `📍 ${m.place}`),
          h('div', { class: 'card-sub' }, (m.body ?? '').slice(0, 200)),
          m.photos?.length > 0 && h('div', { class: 'timeline-photos' }, m.photos.slice(0, 5).map((p) => h('img', { src: p.thumb || blobUrl(p.blobId), alt: '', loading: 'lazy' }))))))))
      : emptyState('💭', 'Keep the moments that matter: a trip, a dinner, a small win.', h('button', { class: 'btn primary', onclick: () => createItem('memory', galleryFolder()) }, '+ New memory')));
  return { el };
}

// ---- search & trash --------------------------------------------------------------------------

export function renderSearch(query) {
  const searchInput = h('input', { id: 'search-page-input', class: 'input search-big', type: 'search', value: query, placeholder: 'Search everything… (#tag to filter)' });
  let t;
  searchInput.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => { location.hash = `#/search?q=${encodeURIComponent(searchInput.value)}`; }, 300);
  });
  // Typing re-renders this page through the URL, so focus has to follow.
  setTimeout(() => {
    searchInput.focus();
    searchInput.setSelectionRange(query.length, query.length);
  }, 0);
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const tagTerms = terms.filter((t) => t.startsWith('#')).map((t) => t.slice(1));
  const words = terms.filter((t) => !t.startsWith('#'));
  const results = q ? sortItems(store.items().filter((i) => {
    const text = itemSearchText(i);
    return words.every((w) => text.includes(w)) && tagTerms.every((t) => (i.tags ?? []).includes(t));
  })) : [];
  const folders = q ? store.folders().filter((f) => words.length && words.every((w) => f.name.toLowerCase().includes(w))) : [];
  // Meaning-based matches arrive a moment later and are listed separately.
  const semanticEl = h('section', { class: 'semantic-results' });
  if (moduleOn('ai') && words.join(' ').length >= 3) {
    semanticEl.append(h('p', { class: 'muted small' }, '✨ Looking for related items by meaning…'));
    semanticSearch(words.join(' '), 20).then(({ results: hits = [], error }) => {
      const seen = new Set(results.map((r) => r.id));
      const related = semanticThreshold(hits).map((r) => store.get(r.id)).filter((i) => i && !i.trashedAt && !seen.has(i.id));
      semanticEl.replaceChildren(...(related.length
        ? [h('h3', { class: 'section-title' }, '✨ Related by meaning'), itemsGrid(related, 'list')]
        : error ? [h('p', { class: 'muted small' }, `Meaning search unavailable: ${error}`)] : []));
    }).catch(() => semanticEl.replaceChildren());
  }
  return {
    destroy: () => clearTimeout(t),
    el: h('div', { class: 'page' },
      h('header', { class: 'page-head' }, h('h1', {}, '🔎 Search')),
      searchInput,
      q && h('p', { class: 'muted' }, `${results.length} exact match${results.length === 1 ? '' : 'es'}`),
      folders.length > 0 && h('div', { class: 'subfolders' }, folders.map((f) => h('a', { class: 'subfolder', href: `#/folder/${f.id}` }, h('span', { class: 'subfolder-icon' }, f.icon ?? '📁'), f.name))),
      q ? (itemsGrid(results, 'list') ?? h('p', { class: 'muted' }, 'No exact matches.')) : emptyState('🔎', 'Type to search titles, text, tasks, captions and tags.'),
      semanticEl),
  };
}

export function renderTrash() {
  const items = store.items({ trashed: true }).sort((a, b) => b.trashedAt - a.trashedAt);
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, '🗑️ Trash'),
      items.length > 0 && h('div', { class: 'head-actions' }, h('button', { class: 'btn danger', onclick: async () => {
        if (!await confirmDialog(`Permanently delete ${items.length} item${items.length > 1 ? 's' : ''} and their attachments? This cannot be undone.`, { title: 'Empty Trash', confirmLabel: 'Delete forever', danger: true })) return;
        for (const i of items) await store.remove(i.id);
      } }, 'Empty Trash'))),
    items.length ? h('div', { class: 'card trash-list' }, items.map((i) => h('div', { class: 'file-row' },
      h('div', {}, h('div', {}, `${TYPES[i.type].icon} `, strikeNodes(rawTitle(i))), h('div', { class: 'muted small' }, `Deleted ${relTime(i.trashedAt)}`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: () => { delete i.trashedAt; if (!store.get(i.folderId)) i.folderId = 'inbox'; store.save(i, { immediate: true }); toast('Restored'); } }, 'Restore'),
        h('button', { class: 'btn small danger', onclick: async () => {
          if (await confirmDialog(`Delete “${itemTitle(i)}” forever?`, { confirmLabel: 'Delete', danger: true })) await store.remove(i.id);
        } }, 'Delete')))))
      : emptyState('✨', 'Trash is empty.'));
  return { el };
}

export function renderNotFound() {
  return { el: h('div', { class: 'page' }, emptyState('🧭', 'This page does not exist (it may have been deleted).', h('a', { class: 'btn', href: '#/home' }, 'Go home'))) };
}

// ---- quick capture window (menu bar / global shortcut) ------------------------------------------

export function renderCapture() {
  const desktop = window.havenDesktop;
  let folderId = 'inbox';
  try { folderId = store.get(localStorage.getItem('haven.captureFolder'))?.id ?? 'inbox'; } catch { /* not critical */ }
  const input = strikeable(h('textarea', { class: 'qc-input', rows: 3, placeholder: 'Capture a thought, paste a link or image, or “[] call mum fri !”' }));
  const hint = h('div', { class: 'qc-hint' });
  const folderSelect = h('select', { class: 'select small', title: 'Save to', onchange: (e) => {
    folderId = e.target.value;
    try { localStorage.setItem('haven.captureFolder', folderId); } catch { /* not critical */ }
  } }, folderOptions(folderId));
  const done = () => {
    input.value = '';
    hint.replaceChildren();
    if (desktop) setTimeout(() => desktop.closeCapture(), 350);
  };
  const save = () => { if (quickCapture(input.value, folderId)) done(); };
  input.addEventListener('input', () => hint.replaceChildren(captureHint(input.value)));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); desktop ? desktop.closeCapture() : (location.hash = '#/home'); }
  });
  input.addEventListener('paste', async (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    await importFiles(files, folderId);
    done();
  });
  const el = h('div', { class: 'quick-capture' },
    h('div', { class: 'qc-head' }, h('img', { src: '/icon.svg', alt: '', class: 'qc-logo' }), h('span', {}, 'Quick capture'), h('span', { class: 'spacer' }), folderSelect),
    input,
    h('div', { class: 'qc-foot' }, hint, h('span', { class: 'spacer' }), h('span', { class: 'muted small' }, h('kbd', {}, '↵'), ' save  ', h('kbd', {}, 'esc'), ' close'),
      h('button', { class: 'btn primary small', onclick: save }, 'Save')));
  const refocus = () => input.focus();
  setTimeout(refocus, 30);
  window.addEventListener('focus', refocus);
  return { el, isForm: true, destroy: () => window.removeEventListener('focus', refocus) };
}
