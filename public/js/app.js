// App shell: boot, lock lifecycle, sidebar, routing and keyboard shortcuts.

import { h, debounce, toast, popupMenu, modal, closeOverlays, readClipboard } from './util.js';
import { api, onLocked, clearPreviewCache } from './api.js';
import { store } from './store.js';
import { MODULES, TYPES, moduleOn, ensureInbox, allTasks, newItem } from './model.js';
import { renderLockScreen, renderWizard } from './onboarding.js';
import { renderSettings, applyAppearance, exportAll, backupDialog, restoreDialog } from './settings.js';
import { renderHome, renderFolder, renderSmart, renderSearch, renderTrash, renderNotFound, renderCapture, createFolder, deleteFolder, newMenu, createItem, clearSelection } from './views.js';
import { renderItemPage, importFiles } from './items.js';
import { assistantPanel, toggleAssistant, organiseInbox, resetAssistant } from './ai.js';
import { forgetModels } from './llm.js';
import { openPalette } from './palette.js';
import { smartPaste } from './smartpaste.js';

const app = document.getElementById('app');
const desktop = window.havenDesktop ?? null;
const captureMode = location.hash.startsWith('#/capture');
let current = null;
let sidebar = null;
let main = null;
let started = false;

if (desktop) document.body.classList.add('desktop');
if (captureMode) document.body.classList.add('capture-mode');

const EXPANDED_KEY = 'haven.expanded';
const expanded = new Set((() => { try { return JSON.parse(localStorage.getItem(EXPANDED_KEY) || '[]'); } catch { return []; } })());
const saveExpanded = () => { try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded])); } catch { /* not critical */ } };

// ---- lifecycle ---------------------------------------------------------------------------

async function boot() {
  applyAppearance(null);
  let state;
  try {
    state = await api('/api/state');
  } catch {
    app.replaceChildren(h('div', { class: 'lock-screen' }, h('div', { class: 'lock-form' }, h('h1', {}, 'Haven server not reachable'), h('p', { class: 'muted' }, 'Start it with `npm start` in the haven folder.'))));
    return;
  }
  if (!state.unlocked) return showLock(state.exists);
  await start();
}

function showLock(exists) {
  teardown();
  app.replaceChildren(renderLockScreen({ exists, onUnlocked: start }));
}

async function start() {
  await store.load();
  if (!store.settings?.setupDone) {
    app.replaceChildren(renderWizard({ onDone: start }));
    return;
  }
  applyAppearance();
  ensureInbox();
  if (captureMode) {
    started = true;
    current = renderCapture();
    app.replaceChildren(current.el);
    return;
  }
  renderShell();
  route();
}

// Runs on every lock: closes what is open and drops all decrypted content the page still holds.
function teardown() {
  current?.destroy?.();
  current = null;
  started = false;
  closeOverlays();
  store.clear();
  resetAssistant();
  clearPreviewCache();
  forgetModels();
  sidebar = null;
  main = null;
  document.body.classList.remove('assistant-open');
  clearSelection();
  document.querySelectorAll('.popup-menu').forEach((n) => n.remove());
  document.getElementById('toast-root').replaceChildren();
}

// Writes edits still waiting for their save timers. The current page goes first: it flushes into the store.
async function flushEdits() {
  current?.destroy?.();
  current = null;
  await store.flush().catch(() => {});
}

async function lock() {
  await flushEdits();
  await api('/api/lock', { method: 'POST' }).catch(() => {});
  showLock(true);
}

onLocked(() => {
  if (!started) return;
  showLock(true);
  toast('Vault locked after inactivity');
});

// Desktop app hooks: the menu bar / app menu can navigate or lock.
desktop?.onCommand?.((cmd, arg) => {
  if (cmd === 'navigate' && started && !captureMode) location.hash = arg;
  else if (cmd === 'new' && started && !captureMode) createItem(arg, 'inbox');
  else if (cmd === 'lock' && started) lock();
  else if (cmd === 'locked' && started) showLock(true);
  else if (cmd === 'flush') flushEdits().finally(() => desktop.flushed());
  else if (cmd === 'palette' && started && !captureMode) openPalette({ actions: paletteActions() });
  else if (cmd === 'reload' && started && !captureMode) store.flush().then(() => store.load()).catch(() => {});
});

// Unlocking in one window (main app, quick capture, another tab) unlocks the others when they get focus.
window.addEventListener('focus', async () => {
  if (started || !document.querySelector('.lock-screen')) return;
  try {
    const { unlocked } = await api('/api/state');
    if (unlocked) start();
  } catch { /* server not reachable */ }
});

// ---- command palette & shortcuts ---------------------------------------------------------

function paletteActions() {
  const go = (hash) => () => { location.hash = hash; };
  const actions = [
    ...Object.entries(TYPES).filter(([k, t]) => moduleOn(t.module) && !['photo', 'document'].includes(k)).map(([k, t]) => ({
      id: `new-${k}`, icon: t.icon, label: `New ${t.label.toLowerCase()}`, keywords: ['create', 'add', k], featured: ['note', 'todo', 'meeting'].includes(k),
      run: () => createItem(k, currentFolderId()),
    })),
    { id: 'new-note-titled', hidden: true, icon: '📝', label: 'New note', run: (title) => {
      const note = store.save(newItem('note', { folderId: currentFolderId(), title }), { immediate: true });
      location.hash = `#/item/${note.id}`;
    } },
    { id: 'upload', icon: '⬆️', label: 'Upload photos or files', keywords: ['import', 'add file', 'photo'], run: () => {
      const input = h('input', { type: 'file', multiple: true });
      input.onchange = () => importFiles([...input.files], currentFolderId());
      input.click();
    } },
    { id: 'new-folder', icon: '📁', label: 'New folder', keywords: ['create folder'], run: () => createFolder(null) },
    { id: 'home', icon: '🏠', label: 'Go to Home', run: go('#/home') },
    ...Object.entries(MODULES).filter(([k, m]) => m.view && moduleOn(k)).map(([, m]) => ({ icon: m.icon, label: `Go to ${m.label}`, run: go(`#/${m.view}`) })),
    { icon: '📥', label: 'Go to Inbox', run: go('#/folder/inbox') },
    { icon: '🗑️', label: 'Go to Trash', run: go('#/trash') },
    { icon: '⚙️', label: 'Settings', keywords: ['preferences', 'options'], run: go('#/settings') },
    moduleOn('ai') && { icon: '✨', label: 'Ask the assistant', shortcut: '⌘J', keywords: ['ai', 'chat'], featured: true, run: () => toggleAssistant(true) },
    moduleOn('ai') && { icon: '🗂️', label: 'Organise Inbox with AI', keywords: ['sort', 'file', 'ai'], run: organiseInbox },
    moduleOn('ai') && { icon: '🪄', label: 'Smart paste into new items', shortcut: '⌘⇧V', keywords: ['paste', 'clipboard', 'split', 'import', 'ai'], run: openSmartPaste },
    { icon: '🌓', label: 'Toggle dark / light theme', keywords: ['theme', 'dark mode', 'appearance'], run: () => {
      const s = store.settings;
      const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
      s.appearance.theme = dark ? 'light' : 'dark';
      store.save(s);
      applyAppearance();
    } },
    { icon: '📤', label: 'Export everything as Markdown', keywords: ['backup', 'download'], run: exportAll },
    { icon: '🔐', label: 'Create encrypted backup', keywords: ['backup', 'export', 'migrate', 'transfer', 'computer'], run: backupDialog },
    { icon: '📥', label: 'Restore from encrypted backup', keywords: ['import', 'backup', 'migrate', 'transfer'], run: restoreDialog },
    { icon: '⌨️', label: 'Keyboard shortcuts', shortcut: '?', run: showShortcuts },
    { icon: '◧', label: 'Hide or show sidebar', shortcut: '⌘\\', keywords: ['sidebar', 'panel', 'focus', 'collapse', 'expand', 'menu'], run: toggleSidebar },
    { icon: '🔒', label: 'Lock vault', shortcut: '⌘⇧L', keywords: ['secure', 'logout'], featured: true, run: lock },
  ];
  return actions.filter(Boolean);
}

function openSmartPaste() {
  const item = store.get((location.hash.match(/^#\/item\/(.+)$/) ?? [])[1]);
  // On a to-do list the clipboard becomes tasks; anywhere else it is split into new items.
  smartPaste({ item: item?.type === 'todo' ? item : null, folderId: currentFolderId(), text: readClipboard(), refresh: route });
}

function showShortcuts() {
  const rows = [
    ['⌘K', 'Command palette: jump anywhere, run anything'],
    ['/', 'Search page'],
    ['n', 'New note in the current folder'],
    ['⌘J', 'Toggle the assistant'],
    ['⌘⇧L', 'Lock the vault'],
    ['⌘\\', 'Hide or show the sidebar (also while typing)'],
    ['⌘B / ⌘I / ⌘K', 'Bold / italic / link (in the editor)'],
    ['⌘⇧X', 'Strikethrough: in notes, titles, tasks, captions, capture and the assistant'],
    moduleOn('ai') && ['⌘⇧V', 'Smart paste: in a note, sort the clipboard into sections; elsewhere, split it into new items'],
    ['Tab / ⇧Tab', 'Indent / outdent list items'],
    ['⌘ or ⇧ + click', 'Select cards for bulk move, tag or trash'],
    ['Esc', 'Close dialogs, clear selection'],
    desktop && ['⌃⌥Space', 'Quick capture from anywhere (menu bar app)'],
    ['?', 'This help'],
  ].filter(Boolean);
  modal({ title: 'Keyboard shortcuts', body: h('div', { class: 'shortcut-list' }, rows.map(([k, d]) => h('div', { class: 'shortcut-row' }, h('kbd', {}, k), h('span', {}, d)))) });
}

// ---- shell -------------------------------------------------------------------------------

const SIDEBAR_KEY = 'haven.sidebarCollapsed';
const narrowScreen = window.matchMedia('(max-width: 860px)');

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : ''); } catch { /* not critical */ }
}

// On a phone the sidebar is an overlay that opens over the page; on wider screens it hides to give the page the room.
function toggleSidebar() {
  if (narrowScreen.matches) document.body.classList.toggle('sidebar-open');
  else setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
}

function renderShell() {
  try { document.body.classList.toggle('sidebar-collapsed', localStorage.getItem(SIDEBAR_KEY) === '1'); } catch { /* not critical */ }
  sidebar = h('nav', { class: 'sidebar' });
  main = h('main', { class: 'main' });
  const topbar = h('div', { class: 'topbar' },
    h('button', { class: 'icon-btn', 'aria-label': 'Menu', onclick: () => document.body.classList.toggle('sidebar-open') }, '☰'),
    h('span', { class: 'brand-name' }, 'Haven'),
    moduleOn('ai') && h('button', { class: 'icon-btn', onclick: () => toggleAssistant() }, '✨'));
  const showSidebar = h('button', { class: 'icon-btn sidebar-show', title: 'Show sidebar (⌘\\)', 'aria-label': 'Show sidebar', onclick: () => setSidebarCollapsed(false) }, '»');
  app.replaceChildren(h('div', { class: 'shell' }, sidebar, h('div', { class: 'main-col' }, showSidebar, topbar, main), moduleOn('ai') ? assistantPanel() : null));
  started = true;
  renderSidebar();
}

const navLink = (href, icon, label, count) => h('a', { class: `nav-link${isActive(href) ? ' active' : ''}`, href },
  h('span', { class: 'nav-icon' }, icon), h('span', { class: 'nav-label' }, label), count ? h('span', { class: 'nav-count' }, count) : null);

function isActive(href) {
  return (location.hash || '#/home') === href;
}

function renderSidebar() {
  if (!sidebar) return;
  const openTasks = allTasks().filter(({ task }) => !task.done).length;
  const trashCount = store.items({ trashed: true }).length;
  const search = h('button', { class: 'search', onclick: () => openPalette({ actions: paletteActions() }) },
    h('span', {}, '⌕  Search or jump to…'), h('kbd', {}, '⌘K'));

  const smart = Object.entries(MODULES).filter(([k, m]) => m.view && moduleOn(k)).map(([k, m]) =>
    navLink(`#/${m.view}`, m.icon, m.label, k === 'todos' ? openTasks : null));

  const foldersHead = h('div', { class: 'nav-section' }, h('span', {}, 'Folders'),
    h('button', { class: 'icon-btn small', title: 'New folder', onclick: () => createFolder(null) }, '+'));
  makeDropTarget(foldersHead, null);

  sidebar.replaceChildren(
    h('div', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '', class: 'brand-logo' }), h('span', { class: 'brand-name' }, 'Haven'),
      h('button', { class: 'icon-btn small', title: 'New…', onclick: (e) => newMenu(e.currentTarget, currentFolderId()) }, '＋'),
      h('button', { class: 'icon-btn small', title: 'Lock vault (⌘⇧L)', onclick: lock }, '🔒'),
      h('button', { class: 'icon-btn small sidebar-hide', title: 'Hide sidebar (⌘\\)', 'aria-label': 'Hide sidebar', onclick: () => setSidebarCollapsed(true) }, '«')),
    search,
    h('div', { class: 'nav-group' }, navLink('#/home', '🏠', 'Home'), ...smart),
    foldersHead,
    h('div', { class: 'folder-tree' }, folderNode(store.get('inbox'), 0), ...store.childFolders(null).filter((f) => f.id !== 'inbox').map((f) => folderNode(f, 0))),
    h('div', { class: 'nav-bottom' },
      navLink('#/trash', '🗑️', 'Trash', trashCount || null),
      navLink('#/settings', '⚙️', 'Settings'),
      h('button', { class: 'nav-link', onclick: showShortcuts }, h('span', { class: 'nav-icon' }, '⌨️'), h('span', { class: 'nav-label' }, 'Shortcuts'), h('kbd', {}, '?')),
      moduleOn('ai') && h('button', { class: 'nav-link', onclick: () => toggleAssistant() }, h('span', { class: 'nav-icon' }, '✨'), h('span', { class: 'nav-label' }, 'Assistant'), h('kbd', {}, '⌘J'))));
}

function folderNode(folder, depth) {
  if (!folder) return null;
  const children = store.childFolders(folder.id);
  const count = store.itemsIn(folder.id).length;
  const isOpen = expanded.has(folder.id);
  const row = h('a', {
    class: `nav-link folder-link${isActive(`#/folder/${folder.id}`) ? ' active' : ''}`,
    href: `#/folder/${folder.id}`,
    draggable: !folder.system,
    style: { paddingLeft: `${8 + depth * 14}px` },
  },
  h('span', { class: `twisty${children.length ? '' : ' hidden'}`, onclick: (e) => {
    e.preventDefault();
    e.stopPropagation();
    isOpen ? expanded.delete(folder.id) : expanded.add(folder.id);
    saveExpanded();
    renderSidebar();
  } }, isOpen ? '▾' : '▸'),
  h('span', { class: 'nav-icon' }, folder.icon ?? '📁'), h('span', { class: 'nav-label' }, folder.name), count ? h('span', { class: 'nav-count' }, count) : null);

  row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-haven-folder', folder.id); e.dataTransfer.effectAllowed = 'move'; });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    popupMenu(row, [
      { icon: '＋', label: 'New item here', onClick: () => newMenu(row, folder.id) },
      { icon: '📁', label: 'New subfolder', onClick: () => createFolder(folder.id) },
      !folder.system && { icon: '🗑️', label: 'Delete folder', danger: true, onClick: () => deleteFolder(folder) },
    ]);
  });
  makeDropTarget(row, folder.id);
  return h('div', { class: 'folder-node' }, row, isOpen ? children.map((c) => folderNode(c, depth + 1)) : null);
}

// Folders accept dropped items (move), dropped folders (nest) and dropped files (import).
function makeDropTarget(el, folderId) {
  el.addEventListener('dragover', (e) => {
    const t = e.dataTransfer.types;
    if (t.includes('application/x-haven-item') || t.includes('application/x-haven-folder') || (folderId && t.includes('Files'))) {
      e.preventDefault();
      el.classList.add('drop-target');
    }
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-target');
    const itemId = e.dataTransfer.getData('application/x-haven-item');
    const draggedFolderId = e.dataTransfer.getData('application/x-haven-folder');
    if (!itemId && !draggedFolderId && !e.dataTransfer.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (itemId && folderId) {
      const item = store.get(itemId);
      const target = store.get(folderId);
      item.folderId = folderId;
      if (!item.area && target.area) item.area = target.area;
      store.save(item);
      toast(`Moved to ${target.name}`);
    } else if (draggedFolderId) {
      if (draggedFolderId === folderId || (folderId && store.descendantFolderIds(draggedFolderId).includes(folderId))) return toast('Cannot move a folder into itself');
      if (folderId === 'inbox') return toast('The Inbox cannot contain folders');
      const f = store.get(draggedFolderId);
      f.parentId = folderId;
      f.order = Date.now();
      store.save(f);
      if (folderId) { expanded.add(folderId); saveExpanded(); }
    } else if (e.dataTransfer.files.length && folderId) {
      importFiles([...e.dataTransfer.files], folderId);
    }
  });
}

function currentFolderId() {
  const m = location.hash.match(/^#\/folder\/(.+)$/);
  if (m) return m[1];
  const item = store.get((location.hash.match(/^#\/item\/(.+)$/) ?? [])[1]);
  return item?.folderId ?? 'inbox';
}

// ---- routing -----------------------------------------------------------------------------

function route() {
  if (!started || captureMode) return;
  const [path, query = ''] = (location.hash.slice(2) || 'home').split('?');
  const [name, id] = path.split('/');
  current?.destroy?.();
  document.body.classList.remove('sidebar-open');

  let view;
  if (name === 'home') view = renderHome();
  else if (name === 'folder') view = renderFolder(id);
  else if (name === 'item') {
    const item = store.get(id);
    view = item && !item.trashedAt ? renderItemPage(item) : renderNotFound();
  } else if (name === 'search') view = renderSearch(new URLSearchParams(query).get('q') ?? '');
  else if (name === 'trash') view = renderTrash();
  else if (name === 'settings') view = renderSettings({ lock });
  else view = renderSmart(name);

  current = { ...view, isItem: name === 'item', isForm: name === 'settings' || view.isForm };
  main.replaceChildren(view.el);
  main.scrollTop = 0;
  renderSidebar();
}

const refreshCurrent = debounce(() => {
  if (!started || captureMode || !current || current.isItem || current.isForm) return;
  const scroll = main.scrollTop;
  const active = document.activeElement;
  if (active && main.contains(active) && ['INPUT', 'TEXTAREA'].includes(active.tagName) && active.value) return; // don't wipe typing
  const focusId = active && main.contains(active) ? active.id : null;
  route();
  main.scrollTop = scroll;
  if (focusId) document.getElementById(focusId)?.focus();
}, 120);

const renderSidebarSoon = debounce(renderSidebar, 80);
store.on(() => {
  if (!started || captureMode) return;
  renderSidebarSoon();
  refreshCurrent();
});
window.addEventListener('haven:refresh', () => refreshCurrent.flush());
window.addEventListener('hashchange', () => { clearSelection(); route(); });
window.addEventListener('beforeunload', () => {
  current?.destroy?.();
  current = null;
  store.flushOnUnload();
});

document.addEventListener('keydown', (e) => {
  if (!started || captureMode) return;
  const mod = e.metaKey || e.ctrlKey;
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  const dialogOpen = Boolean(document.querySelector('.overlay'));
  if (mod && e.key.toLowerCase() === 'k' && !typing) { e.preventDefault(); openPalette({ actions: paletteActions() }); }
  else if (mod && e.key.toLowerCase() === 'k' && typing && !document.activeElement.classList.contains('md-input')) { e.preventDefault(); openPalette({ actions: paletteActions() }); }
  else if (mod && e.key.toLowerCase() === 'j' && moduleOn('ai')) { e.preventDefault(); toggleAssistant(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); lock(); }
  // Works while typing too, so the sidebar can be hidden without leaving the note. Physical key, for any keyboard layout.
  else if (mod && !e.shiftKey && !e.altKey && e.code === 'Backslash') { e.preventDefault(); toggleSidebar(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'v' && moduleOn('ai') && !typing && !dialogOpen) { e.preventDefault(); openSmartPaste(); }
  else if (typing || dialogOpen || mod || e.altKey) return;
  else if (e.key === 'n' && moduleOn('notes')) { e.preventDefault(); createItem('note', currentFolderId()); }
  else if (e.key === '/') { e.preventDefault(); location.hash = '#/search?q='; }
  else if (e.key === '?') { e.preventDefault(); showShortcuts(); }
  else if (e.key === 'Escape' && document.body.classList.contains('assistant-open')) toggleAssistant(false);
});

// Keep server-side auto-lock in sync with real activity while the page is open but idle.
setInterval(async () => {
  if (!started) return;
  try {
    const { unlocked } = await api('/api/state');
    if (!unlocked) { showLock(true); toast('Vault locked'); }
  } catch { /* server stopped */ }
}, 60_000);

boot();
