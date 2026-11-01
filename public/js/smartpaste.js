// Smart paste: the local AI decides where pasted content belongs and how it should look.
//
//  - Sort into sections: splits the paste and files each piece under the right heading of the note.
//  - Clean up & insert:  reformats messy text (e-mails, PDFs, chat logs) as Markdown at the cursor.
//  - Add as tasks:       turns the paste into tasks with dates and priorities (to-do lists).
//  - Rearrange note:     moves the note's own blocks between sections (text is never rewritten).
//  - Paste as new items: splits a dump into notes, to-dos and links, each filed into a folder.
//
// Everything is reviewed before it is applied, and applying can be undone.

import { h, modal, toast, todayISO, uid, isUrl } from './util.js';
import { store } from './store.js';
import { getPreview } from './api.js';
import { renderMarkdown } from './markdown.js';
import { TYPES, newItem, itemTitle, moduleOn } from './model.js';
import { chat, runJson, SYSTEM, contextOptions, folderListForAI, reportAiError } from './llm.js';
import { parseSections, placeIntoNote, noteBlocks, rearrangeNote, coverage } from './sections.js';

const MAX_PASTE = 40_000;

const typing = () => h('div', { class: 'typing' }, h('span'), h('span'), h('span'));

function sectionList(sections) {
  return sections.map((s, i) => (i === 0 ? '0: (top of the note, before any heading)' : `${i}: ${'#'.repeat(s.level)} ${s.title}`)).join('\n');
}

function coverageWarning(source, output) {
  const c = coverage(source, output);
  if (c.ratio >= 0.75 && !c.missingExact.length) return null;
  return h('div', { class: 'notice warn' }, `⚠️ The AI may have left something out (${Math.round(c.ratio * 100)}% of words kept).`,
    c.missingExact.length ? h('div', { class: 'small' }, 'Missing: ', c.missingExact.map((x) => h('code', {}, x))) : null,
    c.missingWords.length ? h('div', { class: 'muted small' }, `Words not found: ${c.missingWords.join(', ')}`) : null,
    h('div', { class: 'muted small' }, 'Check the result below before applying. Dropped greetings and signatures are expected.'));
}

function applyWithUndo(editor, next, message) {
  const before = editor.getValue();
  editor.setValue(next);
  toast(message, { timeout: 8000, action: 'Undo', onAction: () => editor.setValue(before) });
}

// ---- dialog ---------------------------------------------------------------------------------

export function smartPaste({ item = null, editor = null, text = '', refresh, folderId }) {
  if (!moduleOn('ai')) return;
  const sections = parseSections(editor?.getValue() ?? '');
  const hasHeadings = sections.length > 1;
  const modes = [
    editor && { key: 'sections', label: '🗂️ Sort into sections', desc: hasHeadings ? 'Each piece goes under the heading where it belongs. New headings are added if nothing fits.' : 'Splits the content into topics with headings.' },
    editor && { key: 'clean', label: '🧹 Clean up & insert', desc: 'Reformats as tidy Markdown (fixes broken lines, lists, tasks, links) and inserts it at the cursor.' },
    item?.type === 'todo' && { key: 'tasks', label: '✅ Add as tasks', desc: 'Turns the content into tasks with due dates and priorities.' },
    { key: 'items', label: '📥 Split into new items', desc: 'Creates separate notes, to-do lists and links, each filed into a suitable folder.' },
  ].filter(Boolean);
  let mode = item?.type === 'todo' ? 'tasks' : hasHeadings ? 'sections' : editor ? 'clean' : 'items';

  const input = h('textarea', { class: 'input smart-input', rows: 10, placeholder: 'Paste anything here: an e-mail, chat log, meeting transcript, list of links, a brain dump…' });
  // `text` may be a pending clipboard read (the browser can ask for permission first): fill it in when it arrives.
  Promise.resolve(text).then((t) => { if (t && !input.value) input.value = t; }).catch(() => {});
  const desc = h('p', { class: 'muted small' });
  const seg = h('div', { class: 'seg wrap' });
  const renderModes = () => {
    seg.replaceChildren(...modes.map((m) => h('button', { class: `seg-btn${m.key === mode ? ' active' : ''}`, type: 'button', onclick: () => { mode = m.key; renderModes(); } }, m.label)));
    desc.textContent = modes.find((m) => m.key === mode).desc;
  };
  renderModes();

  const m = modal({
    title: '✨ Smart paste',
    wide: true,
    body: h('div', { class: 'stack' }, seg, desc, input, h('p', { class: 'muted small' }, 'Runs on this computer with your local model. You review the result before anything changes.')),
    actions: [{ label: 'Cancel' }, {
      label: 'Continue', primary: true, onClick: (close) => {
        const pasted = input.value.trim();
        if (!pasted) return toast('Paste something first', { error: true });
        if (pasted.length > MAX_PASTE) return toast(`That is a lot of text (${pasted.length.toLocaleString()} characters). Paste up to ${MAX_PASTE.toLocaleString()} at a time.`, { error: true });
        close();
        if (mode === 'sections') sortIntoSections({ item, editor, pasted });
        else if (mode === 'clean') cleanAndInsert({ item, editor, pasted });
        else if (mode === 'tasks') addAsTasks({ item, pasted, refresh });
        else pasteAsItems({ pasted, folderId: folderId ?? item?.folderId ?? 'inbox' });
      },
    }],
  });
  setTimeout(() => input.focus(), 40);
  return m;
}

// ---- sort into sections -------------------------------------------------------------------------

// Models sometimes answer with "2" instead of 2.
function sectionIndex(value, count) {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 && n < count ? n : null;
}

async function sortIntoSections({ item, editor, pasted }) {
  const note = editor.getValue();
  const sections = parseSections(note);
  const hasHeadings = sections.length > 1;
  let r;
  try {
    r = await runJson('Sorting into sections', `The user pasted new content into ${item ? `the ${TYPES[item.type]?.label.toLowerCase()} "${itemTitle(item)}"` : 'a note'}.
Split the pasted content into pieces and put each piece into the section of the note where it belongs by meaning.
${hasHeadings ? `Existing sections (number: heading):\n${sectionList(sections)}` : 'The note has no headings yet: group the content into a few sections with short headings (use "section": null and "newHeading").'}

Rules:
- Keep ALL information: every fact, name, number, date, ID and link, exactly. Do not summarise, translate or invent.
- Format each piece as clean Markdown: join lines broken mid-sentence, use "- " bullets for list-like lines, "- [ ] " for tasks / action items (add "(due YYYY-MM-DD)" when a date is given; today is ${todayISO()}), keep links as Markdown links.
- Drop only pure noise: greetings like "Hi all", e-mail signatures, "Sent from my iPhone", chat timestamps.
- Several pieces may go to the same section. Use a new section only when no existing one fits.
- Do not repeat the section heading inside "markdown".

Return {"placements":[{"section":<number from the list or null>,"newHeading":"short heading, only when section is null","markdown":"..."}]}.

Current note (for context):
"""
${note.slice(0, 6000)}
"""

Pasted content:
"""
${pasted}
"""`, { options: contextOptions(note.slice(0, 6000), pasted, pasted) });
  } catch (err) { return reportAiError(err); }

  const placements = (r.placements ?? []).filter((p) => p && String(p.markdown ?? '').trim())
    .map((p) => ({ section: sectionIndex(p.section, sections.length), newHeading: String(p.newHeading ?? '').trim() || 'More', markdown: String(p.markdown).trim() }));
  if (!placements.length) return toast('The AI could not place this content. Try “Clean up & insert”.', { error: true });

  // Review: every piece can be edited or moved to another section before applying.
  const newHeadings = [...new Set(placements.filter((p) => p.section === null).map((p) => p.newHeading))];
  const options = [
    ...sections.map((s, i) => ({ value: `s${i}`, label: i === 0 ? '(top of the note)' : `${'#'.repeat(s.level)} ${s.title}` })),
    ...newHeadings.map((t) => ({ value: `n:${t}`, label: `＋ New: ${t}` })),
    { value: 'skip', label: '✕ Don’t add' },
  ];
  const rows = placements.map((p) => {
    const select = h('select', { class: 'select small' }, options.map((o) => h('option', { value: o.value, selected: o.value === (p.section !== null ? `s${p.section}` : `n:${p.newHeading}`) }, o.label)));
    const text = h('textarea', { class: 'input mono small', rows: Math.min(8, p.markdown.split('\n').length + 1) });
    text.value = p.markdown;
    return { select, text };
  });
  const collect = () => rows.filter((r) => r.select.value !== 'skip').map(({ select, text }) => (select.value.startsWith('s')
    ? { section: Number(select.value.slice(1)), markdown: text.value }
    : { section: null, newHeading: select.value.slice(2), markdown: text.value }));

  const previewEl = h('div', { class: 'ai-result smart-preview' });
  const showPreview = () => previewEl.replaceChildren(renderMarkdown(placeIntoNote(note, collect()), { cards: false }));
  rows.forEach((r) => { r.select.addEventListener('change', showPreview); r.text.addEventListener('input', showPreview); });
  showPreview();

  modal({
    title: `Place ${placements.length} piece${placements.length > 1 ? 's' : ''} into the note`,
    wide: true,
    body: h('div', { class: 'stack' },
      coverageWarning(pasted, placements.map((p) => p.markdown).join('\n')),
      h('div', { class: 'placements' }, rows.map(({ select, text }) => h('div', { class: 'placement' }, h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Add to'), select), text))),
      h('details', {}, h('summary', { class: 'muted small' }, 'Preview the whole note'), previewEl)),
    actions: [{ label: 'Cancel' }, {
      label: 'Apply', primary: true, onClick: (close) => {
        close();
        applyWithUndo(editor, placeIntoNote(editor.getValue(), collect()), 'Content sorted into sections');
      },
    }],
  });
}

// ---- clean up & insert at the cursor ------------------------------------------------------------

function cleanAndInsert({ item, editor, pasted }) {
  const note = editor.getValue();
  const headings = parseSections(note).slice(1).map((s) => s.title);
  const out = h('div', { class: 'ai-result' }, typing());
  const actionBar = h('div', { class: 'modal-actions' });
  const warnSlot = h('div');
  const controller = new AbortController();
  const m = modal({ title: '🧹 Cleaned up', wide: true, body: h('div', {}, warnSlot, out, actionBar), onClose: () => controller.abort() });
  chat({
    signal: controller.signal,
    options: contextOptions(pasted, pasted),
    onToken: (_, full) => out.replaceChildren(renderMarkdown(full, { cards: false })),
    messages: [{ role: 'system', content: SYSTEM() }, { role: 'user', content: `Reformat the pasted content below as clean, well-structured Markdown so it can be inserted into ${item ? `"${itemTitle(item)}"` : 'a note'}${headings.length ? ` (its sections: ${headings.join(', ')})` : ''}.
- Keep the original language and ALL information: every fact, name, number, date, ID and link, exactly. Do not summarise or add anything.
- Join lines broken mid-sentence, remove pure noise (e-mail signatures, "Sent from my iPhone", quoted reply headers, chat timestamps), turn list-like lines into bullets and to-dos into "- [ ] " items, keep tables as Markdown tables, use "###" sub-headings only when there are clearly separate topics.
- Output only the Markdown, no preamble.

"""
${pasted}
"""` }],
  }).then((result) => {
    const md = result.trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, '$1');
    warnSlot.replaceChildren(coverageWarning(pasted, md) ?? '');
    actionBar.replaceChildren(
      h('button', { class: 'btn', onclick: () => { m.close(); editor.insertAtCursor(pasted); } }, 'Insert original'),
      h('button', { class: 'btn primary', onclick: () => {
        m.close();
        const before = editor.getValue();
        editor.insert(md);
        toast('Inserted cleaned-up content', { timeout: 8000, action: 'Undo', onAction: () => editor.setValue(before) });
      } }, 'Insert'));
  }).catch((err) => { if (err.name !== 'AbortError') out.replaceChildren(h('p', { class: 'error-text' }, `⚠️ ${err.message}`)); });
}

// ---- tasks ----------------------------------------------------------------------------------------

async function addAsTasks({ item, pasted, refresh }) {
  let r;
  try {
    r = await runJson('Finding tasks', `Turn the pasted content into a list of tasks. Every actionable line or sentence becomes one short imperative task (include the person's name if one is responsible). 
Resolve relative dates using today's date (${todayISO()}, ${new Date().toLocaleDateString('en', { weekday: 'long' })}).
Return {"tasks":[{"text":"...","due":"YYYY-MM-DD or null","priority":"high|normal|low"}]}.

"""
${pasted}
"""`, { options: contextOptions(pasted, pasted) });
  } catch (err) { return reportAiError(err); }
  const tasks = (r.tasks ?? []).filter((t) => t?.text);
  if (!tasks.length) return toast('No tasks found in the pasted content');
  const rows = tasks.map((t) => ({ t, check: h('input', { type: 'checkbox', checked: true }), text: h('input', { class: 'input small grow', value: t.text }) }));
  modal({
    title: `Add ${tasks.length} task${tasks.length > 1 ? 's' : ''}`,
    wide: true,
    body: h('div', { class: 'stack' }, rows.map(({ t, check, text }) => h('label', { class: 'check' }, check, text,
      /^\d{4}-\d{2}-\d{2}$/.test(t.due ?? '') && h('span', { class: 'pill due' }, t.due), t.priority === 'high' && h('span', { class: 'pill high' }, 'high')))),
    actions: [{ label: 'Cancel' }, {
      label: 'Add tasks', primary: true, onClick: (close) => {
        const added = rows.filter((r) => r.check.checked && r.text.value.trim()).map(({ t, text }) => ({
          id: uid(), text: text.value.trim(), done: false,
          due: /^\d{4}-\d{2}-\d{2}$/.test(t.due ?? '') ? t.due : null, priority: ['high', 'low'].includes(t.priority) ? t.priority : 'normal',
        }));
        item.tasks = [...(item.tasks ?? []), ...added];
        store.save(item);
        close();
        refresh?.();
        toast(`Added ${added.length} task${added.length === 1 ? '' : 's'}`, { timeout: 8000, action: 'Undo', onAction: () => {
          item.tasks = item.tasks.filter((t) => !added.includes(t));
          store.save(item);
          refresh?.();
        } });
      },
    }],
  });
}

// ---- rearrange an existing note -----------------------------------------------------------------

export async function rearrangeSections({ item, editor }) {
  const note = editor.getValue();
  const { sections, blocks } = noteBlocks(note);
  if (sections.length < 3) return toast('Rearranging needs a note with at least two headings. Try ✨ Tidy up & structure instead.');
  if (blocks.length < 2) return toast('Nothing to rearrange yet');
  if (blocks.length > 300) return toast('This note is too long to rearrange at once', { error: true });
  let r;
  const blockList = blocks.map((b) => `[${b.id}] (now in ${b.section}) ${b.text.replace(/\n/g, ' ⏎ ').slice(0, 400)}`).join('\n');
  try {
    r = await runJson('Rearranging sections', `Reorganise the note "${item ? itemTitle(item) : 'note'}" by moving blocks into the section where each one belongs by meaning.
Sections (number: heading):
${sectionList(sections)}

Blocks ([id] (current section) text):
${blockList}

Rules:
- Every block id must appear exactly once. You only choose where blocks go and their order; their text is kept as is.
- Keep the existing sections and their order. Add a new section (with "heading") only if several blocks clearly belong together and fit nowhere else.
- Order blocks within a section logically (e.g. related items together, chronological when there are dates).
- Section 0 is for an intro or title text only.

Return {"sections":[{"section":<number or null for a new one>,"heading":"only for new sections","blocks":["b1","b2"]}],"summary":"one sentence on what you moved"}.`, { options: contextOptions(blockList) });
  } catch (err) { return reportAiError(err); }

  const layout = (r.sections ?? []).map((entry) => ({ ...entry, section: sectionIndex(entry?.section, sections.length) }));
  const result = rearrangeNote(note, layout);
  if (!result.moved && result.markdown.trim() === note.trim()) return toast('Everything is already in the right place 👍');
  modal({
    title: `Rearranged: ${result.moved} of ${result.total} blocks moved`,
    wide: true,
    body: h('div', { class: 'stack' },
      r.summary && h('p', { class: 'muted' }, String(r.summary)),
      h('p', { class: 'muted small' }, 'Only the position of your text changed; nothing was reworded or removed.'),
      h('div', { class: 'ai-result smart-preview' }, renderMarkdown(result.markdown, { cards: false }))),
    actions: [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: (close) => { close(); applyWithUndo(editor, result.markdown, 'Note rearranged'); } }],
  });
}

// ---- paste as new items ---------------------------------------------------------------------------

const NEW_TYPES = ['note', 'todo', 'link', 'meeting'];

async function pasteAsItems({ pasted, folderId }) {
  let r;
  try {
    r = await runJson('Splitting into items', `Split the pasted content into separate items for a personal notes app.
Item types: "note" (ideas, information, prose), "todo" (a list of tasks), "link" (one URL worth saving; any comment about it goes in "body"), "meeting" (notes from a meeting or call).
- Group related lines into one item; separate unrelated topics. A short paste is usually just one item.
- Keep ALL information exactly (facts, names, numbers, links). Format bodies as clean Markdown. Do not invent anything.
- For tasks resolve relative dates using today's date (${todayISO()}).
- Choose the best folder for each item. Folders (id | path | area):
inbox | Inbox (when unsure)
${folderListForAI()}

Return {"items":[{"type":"note|todo|link|meeting","title":"short specific title","body":"markdown","tasks":[{"text":"...","due":"YYYY-MM-DD or null","priority":"high|normal|low"}],"url":"for links","participants":"for meetings","date":"YYYY-MM-DD for meetings or null","folderId":"id from the list","tags":["1-3 lowercase tags"]}]}

"""
${pasted}
"""`, { options: contextOptions(pasted, pasted) });
  } catch (err) { return reportAiError(err); }

  const items = (r.items ?? []).filter((i) => i && (i.body || i.url || i.tasks?.length || i.title));
  if (!items.length) return toast('The AI could not split this content', { error: true });
  const folderChoices = (selected) => [h('option', { value: 'inbox', selected: selected === 'inbox' }, '📥 Inbox'),
    ...store.folders().filter((f) => f.id !== 'inbox').map((f) => h('option', { value: f.id, selected: f.id === selected }, `${f.icon ?? '📁'} ${store.folderPath(f.id).map((p) => p.name).join(' / ')}`))];

  const rows = items.map((it) => {
    const type = NEW_TYPES.includes(it.type) && moduleOn(TYPES[it.type].module) ? it.type : 'note';
    const target = store.get(it.folderId)?.kind === 'folder' ? it.folderId : folderId;
    const tasks = (it.tasks ?? []).filter((t) => t?.text);
    const detail = type === 'todo' ? `${tasks.length} task${tasks.length === 1 ? '' : 's'}${it.body ? ' + notes' : ''}`
      : type === 'link' ? it.url ?? '' : String(it.body ?? '').replace(/\s+/g, ' ').slice(0, 140);
    return {
      it, type, tasks,
      check: h('input', { type: 'checkbox', checked: true }),
      title: h('input', { class: 'input small grow', value: String(it.title ?? '').slice(0, 120) }),
      folder: h('select', { class: 'select small' }, folderChoices(target)),
      detail,
    };
  });

  modal({
    title: `Create ${rows.length} item${rows.length > 1 ? 's' : ''}`,
    wide: true,
    body: h('div', { class: 'stack' },
      coverageWarning(pasted, items.map((i) => [i.title, i.body, i.url, i.participants, ...(i.tasks ?? []).map((t) => t?.text)].join('\n')).join('\n')),
      h('div', { class: 'file-table' }, rows.map((row) => h('div', { class: 'file-row smart-item' },
        row.check, h('span', { class: 'item-type-icon', title: TYPES[row.type].label }, TYPES[row.type].icon),
        h('div', { class: 'grow stack tight' }, row.title, h('div', { class: 'muted small clamp' }, row.detail)), row.folder)))),
    actions: [{ label: 'Cancel' }, {
      label: 'Create', primary: true, onClick: (close) => {
        const created = [];
        for (const row of rows.filter((x) => x.check.checked)) created.push(createFromSuggestion(row));
        close();
        if (!created.length) return;
        toast(`Created ${created.length} item${created.length > 1 ? 's' : ''}`, {
          timeout: 8000, action: created.length === 1 ? 'Open' : 'Open first', onAction: () => { location.hash = `#/item/${created[0].id}`; },
        });
      },
    }],
  });
}

function createFromSuggestion({ it, type, tasks, title, folder }) {
  const fields = {
    folderId: folder.value, title: title.value.trim(), body: String(it.body ?? '').trim(),
    tags: [...new Set((it.tags ?? []).map((t) => String(t).toLowerCase().replace(/^#/, '')).filter(Boolean))].slice(0, 5),
  };
  if (type === 'todo') {
    fields.tasks = tasks.map((t) => ({
      id: uid(), text: String(t.text), done: false,
      due: /^\d{4}-\d{2}-\d{2}$/.test(t.due ?? '') ? t.due : null, priority: ['high', 'low'].includes(t.priority) ? t.priority : 'normal',
    }));
  }
  // Pasted text can steer the model, so a suggested URL is only accepted if it really is a web link.
  if (type === 'link') {
    const url = String(it.url ?? '').trim();
    if (isUrl(url)) fields.url = url;
    else fields.body = [url, fields.body].filter(Boolean).join('\n\n');
  }
  if (type === 'meeting') {
    fields.participants = String(it.participants ?? '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(it.date ?? '')) fields.date = it.date;
    if (!fields.body) delete fields.body; // keep the template
  }
  const folderArea = store.get(fields.folderId)?.area;
  const item = store.save(newItem(type, { ...fields, ...(folderArea ? { area: folderArea } : {}) }), { immediate: true });
  if (type === 'link' && item.url) {
    getPreview(item.url).then((p) => { item.preview = p; if (!item.title) item.title = p.title; store.save(item); }).catch(() => {});
  }
  return item;
}
