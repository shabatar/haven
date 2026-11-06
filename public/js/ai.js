// AI features built on the local model: assistant panel, item quick actions and Inbox filing.

import { semanticSearch } from './api.js';
import { store } from './store.js';
import { h, modal, toast, popupMenu, todayISO, uid, readClipboard } from './util.js';
import { renderMarkdown } from './markdown.js';
import { TYPES, newItem, itemTitle, itemSearchText, allTasks, moduleOn } from './model.js';
import { getModels, pickModel, chat, runJson, SYSTEM, folderListForAI, reportAiError } from './llm.js';
import { smartPaste, rearrangeSections } from './smartpaste.js';
import { parseSections } from './sections.js';
import { strikeable } from './strike.js';

// ---- context building -------------------------------------------------------------------

export function itemForAI(item, maxChars = 6000) {
  const folder = store.folderPath(item.folderId).map((f) => f.name).join(' / ');
  const parts = [`# ${itemTitle(item)}`, `Type: ${TYPES[item.type]?.label ?? item.type} · Folder: ${folder || 'none'} · Updated: ${new Date(item.updatedAt).toDateString()}`];
  if (item.date) parts.push(`Date: ${item.date}`);
  if (item.participants) parts.push(`Participants: ${item.participants}`);
  if (item.place) parts.push(`Place: ${item.place}`);
  if (item.url) parts.push(`URL: ${item.url}`);
  if (item.preview?.description) parts.push(`Page description: ${item.preview.description}`);
  if (item.subject) parts.push(`Subject: ${item.subject}`);
  if (item.caption) parts.push(`Caption: ${item.caption}`);
  if (item.aiDescription) parts.push(`Image description: ${item.aiDescription}`);
  if (item.tags?.length) parts.push(`Tags: ${item.tags.join(', ')}`);
  if (item.tasks?.length) parts.push('Tasks:', ...item.tasks.map((t) => `- [${t.done ? 'x' : ' '}] ${t.text}${t.due ? ` (due ${t.due})` : ''}`));
  if (item.body) parts.push('', item.body);
  const text = parts.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(truncated)` : text;
}

const STOP = new Set('the and for with that this from what when where which have has had are was were you your about into over then than there their them they how can could would should will just also not but all any our out who why its it’s it\'s me my mine'.split(' '));

// Hybrid retrieval: keyword hits first, then items that match by meaning (local embeddings).
export async function retrieve(query, k = 6) {
  const keyword = keywordRetrieve(query, k);
  let semantic = [];
  try {
    const { results = [] } = await semanticSearch(query, 12);
    semantic = results.filter((r) => r.score >= 0.5).map((r) => store.get(r.id)).filter((i) => i && !i.trashedAt);
  } catch { /* embeddings unavailable */ }
  const out = [];
  for (const item of [...semantic.slice(0, 3), ...keyword, ...semantic.slice(3)]) {
    if (!out.includes(item)) out.push(item);
    if (out.length >= k) break;
  }
  return out;
}

function keywordRetrieve(query, k) {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w));
  if (!words.length) return [];
  return store.items()
    .map((item) => {
      const text = itemSearchText(item);
      const title = itemTitle(item).toLowerCase();
      let score = 0;
      for (const w of words) {
        if (title.includes(w)) score += 4;
        const hits = text.split(w).length - 1;
        score += Math.min(hits, 5);
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt)
    .slice(0, k)
    .map((x) => x.item);
}

function openTasksSummary() {
  const open = allTasks().filter(({ task }) => !task.done);
  if (!open.length) return 'The user has no open tasks.';
  return `Open tasks (${open.length}):\n${open.slice(0, 60).map(({ task, list }) =>
    `- ${task.text}${task.due ? ` (due ${task.due})` : ''}${task.priority === 'high' ? ' [high priority]' : ''} — list "${itemTitle(list)}", area: ${list.area ?? 'none'}`).join('\n')}`;
}

// ---- assistant panel -----------------------------------------------------------------

const panelState = { messages: [], contextItemId: null, useItem: true, useVault: true, controller: null, getEditor: () => null };
let panelEl = null;

// Called on lock: conversations hold decrypted content and must not outlive the session.
export function resetAssistant() {
  panelState.controller?.abort();
  Object.assign(panelState, { messages: [], contextItemId: null, controller: null, getEditor: () => null });
  panelEl = null;
}

export function setAssistantContext(itemId, getEditor = () => null) {
  panelState.contextItemId = itemId;
  panelState.getEditor = getEditor;
  if (panelEl) renderPanel();
}

export function toggleAssistant(force) {
  document.body.classList.toggle('assistant-open', force ?? !document.body.classList.contains('assistant-open'));
  if (document.body.classList.contains('assistant-open')) {
    renderPanel();
    setTimeout(() => panelEl.querySelector('textarea')?.focus(), 50);
  }
}

export function assistantPanel() {
  panelEl = h('aside', { class: 'assistant', 'aria-label': 'AI assistant' });
  return panelEl;
}

async function renderPanel() {
  if (!panelEl) return;
  const item = store.get(panelState.contextItemId);
  const { available, models, error } = await getModels();
  const current = await pickModel();
  if (!panelEl) return; // locked while waiting

  const messagesEl = h('div', { class: 'chat-messages' });
  const renderMessages = () => {
    messagesEl.replaceChildren(...(panelState.messages.length ? panelState.messages.map(messageEl) : [h('div', { class: 'chat-empty' },
      h('div', { class: 'chat-empty-icon' }, '✨'),
      h('p', {}, 'Ask anything about your notes, or get help writing.'),
      h('div', { class: 'chips' }, ['What are my open tasks for this week?', 'Summarise this note', 'Draft a follow-up email for this meeting']
        .map((q) => h('button', { class: 'chip', onclick: () => send(q) }, q))))]));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  };

  const input = strikeable(h('textarea', { class: 'chat-input', rows: 3, placeholder: available ? 'Ask your local assistant…  (Enter to send)' : 'AI is offline' , disabled: !available }));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); }
  });

  async function send(text) {
    text = text.trim();
    if (!text || panelState.controller) return;
    input.value = '';
    const context = [];
    if (panelState.useItem && item) context.push(`The user is currently looking at this item:\n\n${itemForAI(item)}`);
    if (panelState.useVault) {
      const found = (await retrieve(text)).filter((i) => i.id !== item?.id);
      if (found.length) context.push(`Possibly relevant items from the user's vault:\n\n${found.map((i) => itemForAI(i, 2000)).join('\n\n---\n\n')}`);
      if (/task|todo|to-do|due|today|tomorrow|week|deadline|plan|busy/i.test(text)) context.push(openTasksSummary());
    }
    panelState.messages.push({ role: 'user', content: text });
    const reply = { role: 'assistant', content: '', pending: true };
    panelState.messages.push(reply);
    renderMessages();
    const history = panelState.messages.filter((m) => !m.pending && !m.error).slice(-12).map(({ role, content }) => ({ role, content }));
    const messages = [{ role: 'system', content: SYSTEM() + (context.length ? `\n\n${context.join('\n\n')}` : '') }, ...history];
    panelState.controller = new AbortController();
    sendBtn.textContent = 'Stop';
    try {
      await chat({
        messages, signal: panelState.controller.signal,
        onToken: (_, full) => { reply.content = full; updateLast(); },
      });
    } catch (err) {
      if (err.name !== 'AbortError') { reply.content = `⚠️ ${err.message}`; reply.error = true; }
    } finally {
      reply.pending = false;
      panelState.controller = null;
      sendBtn.textContent = 'Send';
      renderMessages();
    }
  }

  const updateLast = () => {
    const last = messagesEl.lastElementChild;
    last?.replaceWith(messageEl(panelState.messages.at(-1)));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  };

  function messageEl(m) {
    if (m.role === 'user') return h('div', { class: 'msg user' }, m.content);
    const content = m.pending && !m.content ? h('div', { class: 'typing' }, h('span'), h('span'), h('span')) : renderMarkdown(m.content, { cards: false });
    return h('div', { class: `msg assistant${m.error ? ' error' : ''}` }, content,
      !m.pending && !m.error && h('div', { class: 'msg-actions' },
        h('button', { class: 'link-btn', onclick: () => { navigator.clipboard.writeText(m.content); toast('Copied'); } }, 'Copy'),
        h('button', { class: 'link-btn', onclick: () => saveAsNote(m.content) }, 'Save as note'),
        panelState.getEditor() && h('button', { class: 'link-btn', onclick: () => { panelState.getEditor().insert(m.content); toast('Inserted into note'); } }, 'Insert into note')));
  }

  const sendBtn = h('button', { class: 'btn primary small', disabled: !available, onclick: () => panelState.controller ? panelState.controller.abort() : send(input.value) }, 'Send');
  const modelSelect = h('select', { class: 'select small', title: 'Model', onchange: (e) => { store.settings.ai.model = e.target.value; store.save(store.settings); } },
    models.filter((m) => m.capabilities.includes('completion')).map((m) => h('option', { value: m.name, selected: m.name === current }, `${m.name}${m.params ? ` · ${m.params}` : ''}`)));

  panelEl.replaceChildren(
    h('div', { class: 'assistant-head' },
      h('div', { class: 'assistant-title' }, '✨ Assistant', h('span', { class: 'badge' }, 'local')),
      h('button', { class: 'icon-btn', title: 'New chat', onclick: () => { panelState.messages = []; renderMessages(); } }, '⟲'),
      h('button', { class: 'icon-btn', title: 'Close', onclick: () => toggleAssistant(false) }, '✕')),
    available ? h('div', { class: 'assistant-opts' }, modelSelect,
      item && h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: panelState.useItem, onchange: (e) => { panelState.useItem = e.target.checked; } }), `Use “${itemTitle(item).slice(0, 24)}”`),
      h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: panelState.useVault, onchange: (e) => { panelState.useVault = e.target.checked; } }), 'Search my vault'))
      : h('div', { class: 'notice' }, error || 'Ollama is not running.', h('br'), h('code', {}, 'ollama serve'), ' then ',
        h('button', { class: 'link-btn', onclick: async () => { await getModels(true); renderPanel(); } }, 'retry')),
    messagesEl,
    h('div', { class: 'chat-compose' }, input, sendBtn));
  renderMessages();
}

function saveAsNote(content) {
  const note = newItem('note', { folderId: 'inbox', body: content, title: `Assistant — ${new Date().toLocaleString()}` });
  store.save(note, { immediate: true });
  toast('Saved to Inbox', { action: 'Open', onAction: () => { location.hash = `#/item/${note.id}`; } });
}

// ---- item quick actions -------------------------------------------------------------------

function streamingResult(title, run, actions) {
  const out = h('div', { class: 'ai-result' }, h('div', { class: 'typing' }, h('span'), h('span'), h('span')));
  const controller = new AbortController();
  let text = '';
  const actionBar = h('div', { class: 'modal-actions' });
  const m = modal({ title, wide: true, body: h('div', {}, out, actionBar), onClose: () => controller.abort() });
  run({ signal: controller.signal, onToken: (_, full) => { text = full; out.replaceChildren(renderMarkdown(full, { cards: false })); } })
    .then((final) => {
      text = final;
      actionBar.replaceChildren(...actions.map((a) => h('button', { class: a.primary ? 'btn primary' : 'btn', onclick: () => { a.onClick(text); m.close(); } }, a.label)));
    })
    .catch((err) => { if (err.name !== 'AbortError') out.replaceChildren(h('p', { class: 'error-text' }, `⚠️ ${err.message}`)); });
}

export function aiActionsMenu(anchor, item, { editor, refresh }) {
  if (!moduleOn('ai')) return;
  const isText = ['note', 'meeting', 'memory', 'link', 'document', 'todo'].includes(item.type);
  const hasImages = item.type === 'photo' || (item.type === 'memory' && item.photos?.length);
  popupMenu(anchor, [
    isText && { icon: '📋', label: 'Summarise', onClick: () => summarise(item, editor) },
    editor && { icon: '🧹', label: item.type === 'meeting' ? 'Organise meeting notes' : 'Tidy up & structure', onClick: () => tidy(item, editor) },
    editor && parseSections(editor.getValue()).length > 2 && { icon: '🔀', label: 'Rearrange content between sections', onClick: () => rearrangeSections({ item, editor }) },
    { icon: '🪄', label: 'Smart paste…', onClick: () => smartPaste({ item, editor, refresh, text: readClipboard() }) },
    isText && { icon: '✅', label: 'Extract action items → to-do list', onClick: () => extractTasks(item) },
    { icon: '🏷️', label: 'Suggest title & tags', onClick: () => suggestTitleTags(item, refresh) },
    { icon: '📁', label: 'Suggest a folder', onClick: () => suggestFolder(item, refresh) },
    hasImages && { icon: '👁️', label: 'Describe photo (vision)', onClick: () => describePhoto(item, refresh) },
    '-',
    { icon: '💬', label: 'Ask about this in chat', onClick: () => { setAssistantContext(item.id, () => editor); toggleAssistant(true); } },
  ]);
}

function summarise(item, editor) {
  streamingResult('Summary', ({ signal, onToken }) => chat({
    signal, onToken,
    messages: [{ role: 'system', content: SYSTEM() }, { role: 'user', content: `Summarise this in 3-6 bullet points, then a one-line TL;DR.\n\n${itemForAI(item, 12000)}` }],
  }), [
    { label: 'Copy', onClick: (t) => navigator.clipboard.writeText(t) },
    { label: 'Save as note', onClick: (t) => saveAsNote(`Summary of “${itemTitle(item)}”\n\n${t}`) },
    editor && { label: 'Insert at top', primary: true, onClick: (t) => editor.setValue(`> **Summary**\n${t.split('\n').map((l) => `> ${l}`).join('\n')}\n\n${editor.getValue()}`) },
  ].filter(Boolean));
}

function tidy(item, editor) {
  const instruction = item.type === 'meeting'
    ? `Reorganise these raw meeting notes into clean Markdown with sections: "## Summary" (2-3 sentences), "## Discussed" (grouped by topic), "## Decisions", "## Action items" (as "- [ ] Owner: task (due date)"; use "Owner: ?" if unknown), "## Open questions". Omit empty sections. Keep every fact, name, ID, number and link exactly. Do not invent anything. Output only the Markdown.`
    : `Rewrite this note as clean, well-structured Markdown: fix formatting, group related points under headings, use lists where useful. Keep the original language, every fact, link and image exactly. Do not add new information. Output only the Markdown.`;
  streamingResult(item.type === 'meeting' ? 'Organised meeting notes' : 'Tidied note', ({ signal, onToken }) => chat({
    signal, onToken,
    messages: [{ role: 'system', content: SYSTEM() }, { role: 'user', content: `${instruction}\n\n---\n${editor.getValue()}` }],
  }), [
    { label: 'Copy', onClick: (t) => navigator.clipboard.writeText(t) },
    { label: 'Add below', onClick: (t) => editor.setValue(`${editor.getValue()}\n\n---\n\n${t}`) },
    { label: 'Replace content', primary: true, onClick: (t) => editor.setValue(t) },
  ]);
}

async function extractTasks(item) {
  let result;
  try {
    result = await runJson('Extracting action items', `Extract concrete action items / to-dos from the content below.
Return {"tasks":[{"text":"short imperative task, include owner name if mentioned","due":"YYYY-MM-DD or null","priority":"high|normal|low"}]}.
Resolve relative dates using today's date (${todayISO()}). Return {"tasks":[]} if there are none.\n\n${itemForAI(item, 12000)}`);
  } catch (err) { return reportAiError(err); }
  const tasks = (result.tasks ?? []).filter((t) => t?.text);
  if (!tasks.length) return toast('No action items found');
  const checks = tasks.map((t) => ({ t, input: h('input', { type: 'checkbox', checked: true }) }));
  modal({
    title: `Found ${tasks.length} action item${tasks.length > 1 ? 's' : ''}`,
    body: h('div', { class: 'stack' }, checks.map(({ t, input }) => h('label', { class: 'check' }, input, h('span', {}, t.text,
      t.due && h('span', { class: 'pill' }, `due ${t.due}`), t.priority === 'high' && h('span', { class: 'pill high' }, 'high'))))),
    actions: [{ label: 'Cancel' }, {
      label: 'Create to-do list', primary: true, onClick: (close) => {
        const chosen = checks.filter((c) => c.input.checked).map(({ t }) => ({
          id: uid(), text: t.text, done: false, due: /^\d{4}-\d{2}-\d{2}$/.test(t.due ?? '') ? t.due : null, priority: ['high', 'low'].includes(t.priority) ? t.priority : 'normal',
        }));
        const list = newItem('todo', { folderId: item.folderId, title: `Action items — ${itemTitle(item)}`, tasks: chosen, body: `From [${itemTitle(item)}](#/item/${item.id})` });
        store.save(list, { immediate: true });
        close();
        toast('To-do list created', { action: 'Open', onAction: () => { location.hash = `#/item/${list.id}`; } });
      },
    }],
  });
}

async function suggestTitleTags(item, refresh) {
  let r;
  try {
    r = await runJson('Suggesting title & tags', `Suggest a short, specific title (max 8 words) and 1-5 lowercase tags for this item.
Return {"title":"...","tags":["..."]}. Existing tags in the vault you may reuse: ${[...new Set(store.items().flatMap((i) => i.tags ?? []))].slice(0, 60).join(', ') || 'none'}.\n\n${itemForAI(item, 6000)}`);
  } catch (err) { return reportAiError(err); }
  const titleInput = h('input', { class: 'input', value: r.title ?? '' });
  const tagsInput = h('input', { class: 'input', value: (r.tags ?? []).join(', ') });
  modal({
    title: 'Suggested title & tags',
    body: h('div', { class: 'stack' }, h('div', { class: 'field' }, h('label', {}, 'Title'), titleInput), h('div', { class: 'field' }, h('label', {}, 'Tags'), tagsInput)),
    actions: [{ label: 'Cancel' }, {
      label: 'Apply', primary: true, onClick: (close) => {
        if (titleInput.value.trim()) item.title = titleInput.value.trim();
        item.tags = [...new Set([...(item.tags ?? []), ...tagsInput.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)])];
        store.save(item);
        close();
        refresh?.();
      },
    }],
  });
}

async function suggestFolder(item, refresh) {
  if (!store.folders().some((f) => f.id !== 'inbox')) return toast('Create some folders first');
  let r;
  try {
    r = await runJson('Finding the best folder', `Pick the single best folder for this item. Folders (id | path | area):\n${folderListForAI()}\n\nReturn {"folderId":"<id from the list>","reason":"short reason"}.\n\nItem:\n${itemForAI(item, 3000)}`);
  } catch (err) { return reportAiError(err); }
  const folder = store.get(r.folderId);
  if (!folder || folder.kind !== 'folder') return toast('The model suggested a folder that does not exist. Try again.', { error: true });
  modal({
    title: 'Move to suggested folder?',
    body: h('div', {}, h('p', {}, h('b', {}, `${folder.icon ?? '📁'} ${store.folderPath(folder.id).map((f) => f.name).join(' / ')}`)), h('p', { class: 'muted' }, r.reason ?? '')),
    actions: [{ label: 'Cancel' }, {
      label: 'Move', primary: true, onClick: (close) => {
        item.folderId = folder.id;
        if (!item.area && folder.area) item.area = folder.area;
        store.save(item);
        close();
        refresh?.();
        toast(`Moved to ${folder.name}`);
      },
    }],
  });
}

async function describePhoto(item, refresh) {
  const model = await pickModel('vision');
  if (!model) return toast('No vision model installed. Try `ollama pull qwen2.5vl` or `llava`.', { error: true });
  const blobIds = item.type === 'photo' ? [item.blobId] : item.photos.slice(0, 3).map((p) => p.blobId);
  let r;
  try {
    r = await runJson('Looking at the photo', 'Describe this photo for a personal photo library. Return {"caption":"one short sentence","description":"2-3 sentences with notable details, text visible, place type, people count (no identification)","tags":["3-6 lowercase tags"]}.', { model, images: blobIds });
  } catch (err) { return reportAiError(err); }
  item.aiDescription = r.description ?? '';
  if (item.type === 'photo' && !item.caption) item.caption = r.caption ?? '';
  if (item.type === 'memory' && !item.body) item.body = r.description ?? '';
  item.tags = [...new Set([...(item.tags ?? []), ...(r.tags ?? []).map((t) => String(t).toLowerCase())])];
  store.save(item);
  refresh?.();
  toast('Description added — your photo is now searchable by its content');
}

// ---- organise inbox -------------------------------------------------------------------------

export async function organiseInbox() {
  const items = store.itemsIn('inbox').slice(0, 25);
  if (!items.length) return toast('Your Inbox is empty 🎉');
  if (!store.folders().some((f) => f.id !== 'inbox')) return toast('Create some folders first, then I can sort your Inbox.');
  let r;
  try {
    r = await runJson(`Sorting ${items.length} Inbox item${items.length > 1 ? 's' : ''}`, `Sort these Inbox items into the user's folders.
Folders (id | path | area):\n${folderListForAI()}

Items:
${items.map((i) => `- id: ${i.id} | type: ${i.type} | title: ${itemTitle(i)} | ${itemSearchText(i).slice(0, 240).replace(/\n/g, ' ')}`).join('\n')}

Return {"moves":[{"itemId":"...","folderId":"<folder id from the list or null if unsure>","reason":"few words"}]} with one entry per item.`);
  } catch (err) { return reportAiError(err); }

  const folders = store.folders().filter((f) => f.id !== 'inbox');
  const rows = items.map((item) => {
    const move = (r.moves ?? []).find((m) => m.itemId === item.id);
    const select = h('select', { class: 'select small' },
      h('option', { value: '' }, '— keep in Inbox —'),
      folders.map((f) => h('option', { value: f.id, selected: move?.folderId === f.id }, store.folderPath(f.id).map((p) => p.name).join(' / '))));
    return { item, select, reason: move?.reason };
  });
  modal({
    title: 'Suggested filing',
    wide: true,
    body: h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Review and adjust, then apply. Nothing moves until you confirm.'),
      h('div', { class: 'file-table' }, rows.map(({ item, select, reason }) => h('div', { class: 'file-row' },
        h('div', {}, h('div', {}, `${TYPES[item.type].icon} ${itemTitle(item)}`), reason && h('div', { class: 'muted small' }, reason)), select)))),
    actions: [{ label: 'Cancel' }, {
      label: 'Apply', primary: true, onClick: (close) => {
        let moved = 0;
        for (const { item, select } of rows) {
          const folder = store.get(select.value);
          if (!folder) continue;
          item.folderId = folder.id;
          if (!item.area && folder.area) item.area = folder.area;
          store.save(item);
          moved++;
        }
        close();
        toast(`Filed ${moved} item${moved === 1 ? '' : 's'}`);
      },
    }],
  });
}
