// Item pages: one editor per item type, sharing a common header.

import { h, debounce, toast, popupMenu, fmtBytes, relTime, makeThumbnail, uid, todayISO, safeHref, trackOverlay } from './util.js';
import { store } from './store.js';
import { api, uploadBlob, getPreview, blobUrl, relatedItems } from './api.js';
import { parseTaskInput, describeDue } from './dates.js';
import { createMarkdownEditor } from './editor.js';
import { createDrawingEditor, exportImage } from './drawing.js';
import { renderMarkdown, linkCard } from './markdown.js';
import { TYPES, AREAS, TEMPLATE_CATEGORIES, itemTitle, rawTitle, moduleOn, newItem } from './model.js';
import { aiActionsMenu, setAssistantContext } from './ai.js';
import { smartPaste } from './smartpaste.js';
import { useTemplate, generateTemplate } from './templates.js';
import { findPlaceholders } from './placeholders.js';
import { strikeNodes, strikeable } from './strike.js';
import { exportMenu } from './exporter.js';

// Smart paste for whichever item page is open (editors are created inside per-type bodies).
let activeSmartPaste = null;

export function folderOptions(selectedId, { includeNone = false } = {}) {
  const out = includeNone ? [h('option', { value: '' }, '— none —')] : [];
  const walk = (parentId, depth) => {
    for (const f of store.childFolders(parentId)) {
      out.push(h('option', { value: f.id, selected: f.id === selectedId }, `${' '.repeat(depth)}${f.icon ?? '📁'} ${f.name}`));
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function trashItem(item, after) {
  item.trashedAt = Date.now();
  store.save(item, { immediate: true });
  toast(`Moved “${itemTitle(item)}” to Trash`, {
    action: 'Undo', onAction: () => { delete item.trashedAt; store.save(item, { immediate: true }); },
  });
  after?.();
}

export function openLightbox(images, index = 0) {
  let i = index;
  const img = h('img', { class: 'lightbox-img', alt: '' });
  const caption = h('div', { class: 'lightbox-caption' });
  const show = () => {
    img.src = blobUrl(images[i].blobId);
    caption.replaceChildren(...strikeNodes(images[i].caption), images[i].itemId ? h('a', { href: `#/item/${images[i].itemId}`, onclick: () => close() }, ' Open →') : '');
  };
  const nav = (d) => { i = (i + d + images.length) % images.length; show(); };
  const onKey = (e) => {
    if (e.key === 'ArrowRight') nav(1);
    else if (e.key === 'ArrowLeft') nav(-1);
    else if (e.key === 'Escape') close();
  };
  const close = () => { untrack(); overlay.remove(); document.removeEventListener('keydown', onKey); };
  const overlay = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === overlay) close(); } },
    images.length > 1 && h('button', { class: 'lb-nav left', onclick: () => nav(-1) }, '‹'),
    h('figure', {}, img, caption),
    images.length > 1 && h('button', { class: 'lb-nav right', onclick: () => nav(1) }, '›'),
    h('button', { class: 'lb-close', onclick: close }, '✕'));
  document.body.append(overlay);
  const untrack = trackOverlay(close);
  document.addEventListener('keydown', onKey);
  show();
}

function tagEditor(item, onChange) {
  const wrap = h('div', { class: 'tags-editor' });
  const input = h('input', { class: 'tag-input', placeholder: '+ tag' });
  const render = () => {
    wrap.replaceChildren(...(item.tags ?? []).map((t) => h('span', { class: 'tag' }, `#${t}`,
      h('button', { class: 'tag-x', title: 'Remove tag', onclick: () => { item.tags = item.tags.filter((x) => x !== t); render(); onChange(); } }, '×'))), input);
  };
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) {
      e.preventDefault();
      const tag = input.value.trim().toLowerCase().replace(/^#/, '');
      item.tags = [...new Set([...(item.tags ?? []), tag])];
      input.value = '';
      render();
      onChange();
      input.focus();
    } else if (e.key === 'Backspace' && !input.value && item.tags?.length) {
      item.tags = item.tags.slice(0, -1);
      render();
      onChange();
      input.focus();
    }
  });
  render();
  return wrap;
}

// ---- page -------------------------------------------------------------------------

export function renderItemPage(item) {
  let editor = null;
  let cleanup = [];
  const save = debounce(() => store.save(item, { silent: true }), 300);
  const saveLoud = () => { save.cancel(); store.save(item); };
  const status = h('span', { class: 'save-status', title: 'Everything is saved automatically and encrypted' }, `Edited ${relTime(item.updatedAt)}`);
  const setStatus = (st) => {
    status.dataset.state = st;
    status.textContent = st === 'saving' ? 'Saving…' : st === 'error' ? '⚠ Not saved' : '✓ Saved';
  };
  const offStatus = store.onStatus(setStatus);
  const touch = () => { setStatus('saving'); save(); };

  const title = strikeable(h('input', { class: 'item-title', value: item.title ?? '', placeholder: itemTitle({ ...item, title: '' }) }));
  title.addEventListener('input', () => { item.title = title.value; touch(); });

  const folderSelect = h('select', { class: 'select small', title: 'Folder', onchange: (e) => {
    item.folderId = e.target.value;
    const f = store.get(item.folderId);
    if (f?.area && !item.area) { item.area = f.area; areaSelect.value = f.area; }
    saveLoud();
    renderCrumbs();
  } }, folderOptions(item.folderId));

  const areaSelect = h('select', { class: 'select small', title: 'Life area', onchange: (e) => { item.area = e.target.value || null; saveLoud(); } },
    h('option', { value: '' }, 'No area'), Object.entries(AREAS).map(([k, a]) => h('option', { value: k, selected: item.area === k }, `${a.icon} ${a.label}`)));

  const pinBtn = h('button', { class: `icon-btn${item.pinned ? ' active' : ''}`, title: 'Pin to Home', onclick: () => {
    item.pinned = !item.pinned;
    pinBtn.classList.toggle('active', item.pinned);
    saveLoud();
  } }, '📌');

  const crumbs = h('div', { class: 'crumbs' });
  const renderCrumbs = () => crumbs.replaceChildren(...store.folderPath(item.folderId).flatMap((f, i) => [
    i ? h('span', { class: 'crumb-sep' }, '/') : '', h('a', { href: `#/folder/${f.id}` }, `${f.icon ?? '📁'} ${f.name}`)]),
    h('span', { class: 'crumb-sep' }, '/'), h('span', { class: 'muted' }, TYPES[item.type].label));
  renderCrumbs();

  const bodyEl = h('div', { class: 'item-body' });
  const relatedEl = h('section', { class: 'related' });
  if (moduleOn('ai')) loadRelated(item, relatedEl);
  const page = h('div', { class: `item-page type-${item.type}` },
    h('div', { class: 'item-top' }, crumbs, status),
    h('div', { class: 'item-titlebar' }, h('span', { class: 'item-type-icon', title: TYPES[item.type].label }, TYPES[item.type].icon), title),
    h('div', { class: 'item-meta' }, folderSelect, areaSelect, tagEditor(item, touch), h('div', { class: 'spacer' }), pinBtn,
      moduleOn('ai') && h('button', { class: 'btn small ai-btn', onclick: (e) => aiActionsMenu(e.currentTarget, item, { editor, refresh: rerender }) }, '✨ AI'),
      h('button', { class: 'icon-btn', title: 'More', onclick: (e) => moreMenu(e.currentTarget) }, '⋯')),
    bodyEl,
    relatedEl);

  function moreMenu(anchor) {
    popupMenu(anchor, [
      { icon: '⧉', label: 'Duplicate', onClick: () => {
        const copy = { ...structuredClone(item), id: uid(), title: `${rawTitle(item)} (copy)`, createdAt: Date.now(), pinned: false };
        store.save(copy, { immediate: true });
        location.hash = `#/item/${copy.id}`;
      } },
      { icon: '📤', label: 'Export or copy…', onClick: () => exportMenu(anchor, [item]) },
      item.type === 'drawing' && { icon: '⬇️', label: 'Download PNG', onClick: () => downloadDrawing(item) },
      item.blobId && { icon: '📥', label: 'Download original file', onClick: () => { location.href = `${blobUrl(item.blobId)}?download=1`; } },
      '-',
      { icon: '🗑️', label: 'Move to Trash', danger: true, onClick: () => trashItem(item, () => { location.hash = `#/folder/${item.folderId}`; }) },
    ]);
  }

  function rerender() {
    cleanup.forEach((fn) => fn());
    cleanup = [];
    const built = BODY[item.type](item, { touch, saveLoud, refresh: rerender, onCleanup: (fn) => cleanup.push(fn) });
    editor = built.editor ?? null;
    bodyEl.replaceChildren(built.el);
    title.value = item.title ?? '';
    renderCrumbs();
    setAssistantContext(item.id, () => editor);
    activeSmartPaste = (text) => smartPaste({ item, editor, text, refresh: rerender });
  }
  rerender();

  return {
    el: page,
    destroy: () => { save.flush(); offStatus(); cleanup.forEach((fn) => fn()); setAssistantContext(null); activeSmartPaste = null; },
  };
}

// "Related" strip under an item, found by meaning via the local embedding index.
async function loadRelated(item, el) {
  const { results = [] } = await relatedItems(item.id).catch(() => ({}));
  const top = results[0]?.score ?? 0;
  const related = results.filter((r) => r.score >= Math.max(0.55, top - 0.08)).map((r) => store.get(r.id)).filter((i) => i && !i.trashedAt).slice(0, 4);
  if (!related.length) return;
  el.replaceChildren(h('h4', { class: 'section-label' }, '✨ Related'),
    h('div', { class: 'related-list' }, related.map((r) => h('a', { class: 'related-item', href: `#/item/${r.id}` },
      h('span', {}, TYPES[r.type]?.icon), h('span', { class: 'related-title' }, strikeNodes(rawTitle(r))),
      h('span', { class: 'muted small' }, store.get(r.folderId)?.name ?? '')))));
}

// Task input that understands dates and priority ("Call mum fri !") and previews what it parsed.
export function taskEntry({ onAdd, placeholder = 'Add a task… try “Call mum fri !” or “Pay rent by 1 dec”' }) {
  const input = strikeable(h('input', { class: 'input grow task-entry', placeholder }));
  const hint = h('div', { class: 'parse-hint' });
  const update = () => {
    const p = parseTaskInput(input.value);
    hint.replaceChildren(...(input.value.trim() && (p.due || p.priority !== 'normal') ? [
      p.due && h('span', { class: 'pill due' }, `📅 ${describeDue(p.due)}`),
      p.priority !== 'normal' && h('span', { class: `pill ${p.priority === 'high' ? 'high' : ''}` }, p.priority === 'high' ? '⚑ High priority' : '↓ Low priority'),
    ].filter(Boolean) : []));
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !input.value.trim()) return;
    e.preventDefault();
    const p = parseTaskInput(input.value);
    onAdd({ id: uid(), text: p.text, done: false, due: p.due, priority: p.priority });
    input.value = '';
    update();
  });
  return { el: h('div', { class: 'task-entry-wrap' }, input, hint), input };
}

function downloadDrawing(item) {
  h('a', { href: exportImage(item.drawing), download: `${itemTitle(item)}.png` }).click();
}

// ---- per-type bodies -------------------------------------------------------------------------

function notesEditor(item, touch, opts = {}) {
  return createMarkdownEditor({
    value: item.body ?? '', onChange: (v) => { item.body = v; touch(); },
    onSmartPaste: moduleOn('ai') ? (text) => activeSmartPaste?.(text) : null, ...opts,
  });
}

const field = (label, input) => h('label', { class: 'inline-field' }, h('span', {}, label), input);

const BODY = {
  note(item, { touch }) {
    const editor = notesEditor(item, touch);
    return { el: editor.el, editor };
  },

  meeting(item, { touch }) {
    const date = h('input', { type: 'date', class: 'input small', value: item.date ?? '', oninput: (e) => { item.date = e.target.value; touch(); } });
    const people = h('input', { class: 'input small grow', value: item.participants ?? '', placeholder: 'Who was there?', oninput: (e) => { item.participants = e.target.value; touch(); } });
    const editor = notesEditor(item, touch, { placeholder: 'Type or paste raw notes. Then use ✨ AI → Organise meeting notes.' });
    return { el: h('div', { class: 'stack' }, h('div', { class: 'row' }, field('Date', date), field('Participants', people)), editor.el), editor };
  },

  link(item, { touch, saveLoud }) {
    const cardSlot = h('div', { class: 'link-preview-slot' });
    const showCard = () => cardSlot.replaceChildren(item.preview ? linkCard({ ...item.preview, url: item.url }) : item.url ? h('p', { class: 'muted' }, 'No preview yet.') : '');
    const fetchIt = async (refresh = false) => {
      if (!item.url) return;
      cardSlot.replaceChildren(h('p', { class: 'muted' }, 'Fetching preview…'));
      try {
        const p = refresh
          ? await api(`/api/preview?url=${encodeURIComponent(item.url)}&refresh=1`)
          : await getPreview(item.url);
        item.preview = p;
        if (!item.title && p.title) item.title = p.title;
        saveLoud();
      } catch (err) {
        toast(`Preview failed: ${err.message}`, { error: true });
      }
      showCard();
    };
    const url = h('input', { class: 'input grow', type: 'url', value: item.url ?? '', placeholder: 'https://…' });
    url.addEventListener('change', () => { item.url = url.value.trim(); item.preview = null; touch(); fetchIt(); });
    const md = () => `[${(item.preview?.title || item.title || item.url).replace(/[[\]]/g, '')}](${item.url})`;
    const editor = notesEditor(item, touch, { placeholder: 'Why did you save this? Notes, quotes, highlights…', minHeight: 180 });
    showCard();
    if (item.url && !item.preview) fetchIt();
    return {
      el: h('div', { class: 'stack' },
        h('div', { class: 'row' }, url,
          h('button', { class: 'btn small', onclick: () => fetchIt(true) }, '↻ Refresh'),
          h('button', { class: 'btn small', title: 'Copy as Markdown link', onclick: () => { navigator.clipboard.writeText(md()); toast('Markdown link copied'); } }, 'Copy as Markdown'),
          h('a', { class: 'btn small', href: safeHref(item.url), target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗')),
        cardSlot, editor.el),
      editor,
    };
  },

  todo(item, { touch, saveLoud }) {
    item.tasks ??= [];
    item.tasks.forEach((t) => { t.id ??= uid(); });
    let showDone = false;
    const list = h('div', { class: 'tasks' });
    const progress = h('div', { class: 'progress' });

    const renderTasks = () => {
      const open = item.tasks.filter((t) => !t.done);
      const done = item.tasks.filter((t) => t.done);
      const pct = item.tasks.length ? Math.round((done.length / item.tasks.length) * 100) : 0;
      progress.replaceChildren(h('div', { class: 'progress-track' }, h('div', { class: 'progress-bar', style: { width: `${pct}%` } })), h('span', { class: 'muted small' }, `${done.length}/${item.tasks.length} done`));
      list.replaceChildren(
        ...open.map(taskRow),
        done.length ? h('button', { class: 'link-btn done-toggle', onclick: () => { showDone = !showDone; renderTasks(); } }, `${showDone ? '▾' : '▸'} Completed (${done.length})`) : '',
        ...(showDone ? done.map(taskRow) : []));
    };

    const taskRow = (task) => {
      const text = strikeable(h('input', { class: 'task-text', value: task.text, oninput: (e) => { task.text = e.target.value; touch(); } }));
      text.addEventListener('keydown', (e) => { if (e.key === 'Enter') entry.input.focus(); });
      const today = todayISO();
      const row = h('div', { class: `task${task.done ? ' done' : ''}${task.due && task.due < today && !task.done ? ' overdue' : ''}`, draggable: !task.done },
        !task.done && h('span', { class: 'drag-handle', title: 'Drag to reorder' }, '⋮⋮'),
        h('input', { type: 'checkbox', class: 'task-check', checked: task.done, onchange: (e) => {
          task.done = e.target.checked;
          task.doneAt = task.done ? Date.now() : null;
          saveLoud();
          renderTasks();
        } }),
        text,
        h('button', { class: `prio prio-${task.priority ?? 'normal'}`, title: 'Priority (click to change)', onclick: (e) => {
          const order = ['normal', 'high', 'low'];
          task.priority = order[(order.indexOf(task.priority ?? 'normal') + 1) % 3];
          e.currentTarget.className = `prio prio-${task.priority}`;
          saveLoud();
        } }, '⚑'),
        h('input', { type: 'date', class: 'task-due', value: task.due ?? '', title: 'Due date', onchange: (e) => { task.due = e.target.value || null; saveLoud(); renderTasks(); } }),
        h('button', { class: 'icon-btn small', title: 'Delete task', onclick: () => {
          const index = item.tasks.indexOf(task);
          item.tasks.splice(index, 1);
          saveLoud();
          renderTasks();
          toast('Task deleted', { action: 'Undo', onAction: () => { item.tasks.splice(index, 0, task); saveLoud(); renderTasks(); } });
        } }, '×'));
      row.addEventListener('dragstart', (e) => {
        if (e.target !== row) return;
        e.dataTransfer.setData('application/x-haven-task', task.id);
        e.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes('application/x-haven-task') || task.done) return;
        e.preventDefault();
        const below = e.offsetY > row.offsetHeight / 2;
        row.classList.toggle('drop-below', below);
        row.classList.toggle('drop-above', !below);
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
      row.addEventListener('drop', (e) => {
        const id = e.dataTransfer.getData('application/x-haven-task');
        const below = row.classList.contains('drop-below');
        row.classList.remove('drop-above', 'drop-below');
        const moving = item.tasks.find((t) => t.id === id);
        if (!moving || moving === task) return;
        e.preventDefault();
        item.tasks.splice(item.tasks.indexOf(moving), 1);
        item.tasks.splice(item.tasks.indexOf(task) + (below ? 1 : 0), 0, moving);
        saveLoud();
        renderTasks();
      });
      return row;
    };

    const entry = taskEntry({ onAdd: (task) => { item.tasks.push(task); saveLoud(); renderTasks(); } });
    renderTasks();
    const editor = notesEditor(item, touch, { placeholder: 'Notes for this list (optional)', minHeight: 120 });
    return { el: h('div', { class: 'stack' }, progress, h('div', { class: 'card tasks-card' }, list, entry.el), h('h4', { class: 'section-label' }, 'Notes'), editor.el), editor };
  },

  drawing(item, { saveLoud, onCleanup }) {
    const persist = debounce((doc) => {
      item.drawing = doc;
      item.thumb = exportImage(doc, 480, 'image/jpeg');
      saveLoud();
    }, 800);
    const ed = createDrawingEditor({ data: item.drawing, onChange: (doc) => persist(structuredClone(doc)) });
    onCleanup(() => { persist.flush(structuredClone(ed.getData())); ed.destroy(); });
    return { el: ed.el };
  },

  photo(item, { touch }) {
    const img = h('img', { class: 'photo-full', src: blobUrl(item.blobId), alt: item.caption ?? '', onclick: () => openLightbox([{ blobId: item.blobId, caption: item.caption }]) });
    const caption = strikeable(h('input', { class: 'input grow', value: item.caption ?? '', placeholder: 'Add a caption', oninput: (e) => { item.caption = e.target.value; touch(); } }));
    const date = h('input', { type: 'date', class: 'input small', value: item.date ?? '', oninput: (e) => { item.date = e.target.value; touch(); } });
    const editor = notesEditor(item, touch, { placeholder: 'The story behind this photo…', minHeight: 140 });
    return {
      el: h('div', { class: 'stack' }, h('div', { class: 'photo-stage' }, img), h('div', { class: 'row' }, field('Caption', caption), field('Date', date)),
        item.aiDescription && h('div', { class: 'ai-note' }, h('b', {}, '✨ AI description: '), item.aiDescription), editor.el),
      editor,
    };
  },

  memory(item, { touch, saveLoud }) {
    item.photos ??= [];
    const grid = h('div', { class: 'memory-photos' });
    const renderPhotos = () => grid.replaceChildren(
      ...item.photos.map((p, i) => h('div', { class: 'memory-photo' },
        h('img', { src: p.thumb || blobUrl(p.blobId), alt: '', onclick: () => openLightbox(item.photos.map((x) => ({ blobId: x.blobId })), i) }),
        h('button', { class: 'photo-x', title: 'Remove photo', onclick: () => { item.photos.splice(i, 1); saveLoud(); renderPhotos(); } }, '×'))),
      h('button', { class: 'memory-add', onclick: () => picker.click() }, '+ Add photos'));
    const addFiles = async (files) => {
      for (const file of files.filter((f) => f.type.startsWith('image/'))) {
        try {
          const [{ id }, thumb] = await Promise.all([uploadBlob(file), makeThumbnail(file)]);
          item.photos.push({ blobId: id, thumb, name: file.name });
          saveLoud();
          renderPhotos();
        } catch (err) { toast(`Could not add ${file.name}: ${err.message}`, { error: true }); }
      }
    };
    const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
    grid.addEventListener('dragover', (e) => { e.preventDefault(); grid.classList.add('drop-hover'); });
    grid.addEventListener('dragleave', () => grid.classList.remove('drop-hover'));
    grid.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); grid.classList.remove('drop-hover'); addFiles([...e.dataTransfer.files]); });
    renderPhotos();

    const moods = ['', '😊', '🥰', '🤩', '😌', '😂', '😐', '😢', '😴', '🥳'];
    const date = h('input', { type: 'date', class: 'input small', value: item.date ?? '', oninput: (e) => { item.date = e.target.value; touch(); } });
    const place = h('input', { class: 'input small grow', value: item.place ?? '', placeholder: 'Where?', oninput: (e) => { item.place = e.target.value; touch(); } });
    const mood = h('select', { class: 'select small', onchange: (e) => { item.mood = e.target.value; saveLoud(); } }, moods.map((m) => h('option', { value: m, selected: item.mood === m }, m || '—')));
    const editor = notesEditor(item, touch, { placeholder: 'What happened? How did it feel?', minHeight: 200 });
    return { el: h('div', { class: 'stack' }, h('div', { class: 'row' }, field('Date', date), field('Place', place), field('Mood', mood)), grid, picker,
      item.aiDescription && h('div', { class: 'ai-note' }, h('b', {}, '✨ '), item.aiDescription), editor.el), editor };
  },

  template(item, { touch, saveLoud, refresh }) {
    const subjectField = field('Subject', h('input', { class: 'input small grow', value: item.subject ?? '', placeholder: 'Subject line', oninput: (e) => { item.subject = e.target.value; touch(); } }));
    const showSubject = () => { subjectField.style.display = item.category === 'email' ? '' : 'none'; };
    showSubject();
    const category = h('select', { class: 'select small', onchange: (e) => { item.category = e.target.value; showSubject(); saveLoud(); } },
      Object.entries(TEMPLATE_CATEGORIES).map(([k, c]) => h('option', { value: k, selected: item.category === k }, `${c.icon} ${c.label}`)));
    const found = h('div', { class: 'chips' });
    const showFound = () => {
      const names = findPlaceholders(item.category === 'email' ? item.subject : '', item.body);
      found.replaceChildren(...(names.length ? names.map((n) => h('span', { class: 'pill' }, n))
        : [h('span', { class: 'muted small' }, 'Put anything that changes in double braces, like {{name}}. You fill those in each time you use the template.')]));
    };
    showFound();
    const body = strikeable(h('textarea', { class: 'input template-body', rows: 14, placeholder: 'Hi {{name}},\n\nThanks for reporting {{issue}}…', oninput: (e) => { item.body = e.target.value; touch(); showFound(); } }));
    body.value = item.body ?? '';
    subjectField.addEventListener('input', showFound);
    return { el: h('div', { class: 'stack' },
      h('div', { class: 'row' }, field('Type', category), subjectField),
      body, found,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => useTemplate(item) }, 'Use template'),
        moduleOn('ai') && h('button', { class: 'btn ai-btn', onclick: () => generateTemplate({ item, onApply: refresh }) }, '✨ Write with AI'))) };
  },

  document(item, { touch, saveLoud, onCleanup }) {
    const previewSlot = h('div', { class: 'doc-preview' });
    const url = item.blobId ? blobUrl(item.blobId) : null;
    const mime = item.mime || '';
    if (!url) previewSlot.append(h('p', { class: 'muted' }, 'No file attached.'));
    else if (mime.startsWith('image/')) previewSlot.append(h('img', { src: url, class: 'photo-full', alt: '' }));
    else if (mime === 'application/pdf') previewSlot.append(h('iframe', { src: url, class: 'pdf-frame', title: item.fileName }));
    else if (mime.startsWith('video/')) previewSlot.append(h('video', { src: url, controls: true, class: 'photo-full' }));
    else if (mime.startsWith('audio/')) previewSlot.append(h('audio', { src: url, controls: true }));
    else if (/^text\/|json|xml|csv|markdown|yaml/.test(mime) || /\.(md|txt|csv|json|log|ya?ml|xml)$/i.test(item.fileName)) {
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      fetch(`${url}?download=1`, { signal: controller.signal }).then((r) => r.text()).then((text) => {
        previewSlot.replaceChildren(/\.md$/i.test(item.fileName) || mime.includes('markdown') ? renderMarkdown(text) : h('pre', { class: 'text-preview' }, text.slice(0, 200_000)));
      }).catch(() => {});
    } else {
      previewSlot.append(h('p', { class: 'muted' }, 'No preview for this file type. Use Download to open it in another app.'));
    }

    const replace = h('input', { type: 'file', hidden: true, onchange: async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const { id } = await uploadBlob(file);
      Object.assign(item, { blobId: id, fileName: file.name, mime: file.type, size: file.size });
      saveLoud();
      location.reload();
    } });
    const editor = notesEditor(item, touch, { placeholder: 'Notes about this document…', minHeight: 140 });
    return {
      el: h('div', { class: 'stack' },
        h('div', { class: 'doc-card card' }, h('div', { class: 'doc-icon' }, docIcon(item)),
          h('div', { class: 'grow' }, h('div', { class: 'doc-name' }, item.fileName || 'No file'), h('div', { class: 'muted small' }, `${mime || 'unknown type'} · ${fmtBytes(item.size)}`)),
          url && h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener' }, 'Open'),
          url && h('a', { class: 'btn small', href: `${url}?download=1` }, 'Download'),
          h('button', { class: 'btn small', onclick: () => replace.click() }, 'Replace'), replace),
        previewSlot, editor.el),
      editor,
    };
  },
};

export function docIcon(item) {
  const n = (item.fileName || '').toLowerCase();
  const m = item.mime || '';
  if (m === 'application/pdf' || n.endsWith('.pdf')) return '📕';
  if (m.startsWith('image/')) return '🖼️';
  if (m.startsWith('video/')) return '🎞️';
  if (m.startsWith('audio/')) return '🎵';
  if (/\.(xlsx?|csv|numbers)$/.test(n)) return '📊';
  if (/\.(pptx?|key)$/.test(n)) return '📽️';
  if (/\.(docx?|pages|rtf|odt)$/.test(n)) return '📘';
  if (/\.(zip|rar|7z|tar|gz)$/.test(n)) return '🗜️';
  return '📄';
}

// Creates items from dropped/pasted files: images become photos, everything else documents.
export async function importFiles(files, folderId) {
  const created = [];
  for (const file of files) {
    try {
      const { id } = await uploadBlob(file);
      let item;
      if (file.type.startsWith('image/') && moduleOn('gallery')) {
        const thumb = await makeThumbnail(file).catch(() => null);
        item = { type: 'photo', blobId: id, thumb, caption: file.name.replace(/\.[^.]+$/, ''), date: file.lastModified ? new Date(file.lastModified).toISOString().slice(0, 10) : todayISO() };
      } else {
        item = { type: 'document', blobId: id, fileName: file.name, mime: file.type, size: file.size, title: file.name };
      }
      created.push(store.save(newItem(item.type, { folderId, ...item }), { immediate: true }));
    } catch (err) {
      toast(`Could not import ${file.name}: ${err.message}`, { error: true });
    }
  }
  if (created.length) toast(`Added ${created.length} file${created.length > 1 ? 's' : ''}`);
  return created;
}
