// Item types, modules, organisation templates and factories for new objects.

import { store } from './store.js';
import { uid, todayISO } from './util.js';
import { plainStrike } from './strike.js';

export const TYPES = {
  note: { label: 'Note', icon: '📝', module: 'notes' },
  todo: { label: 'To-do list', icon: '✅', module: 'todos' },
  meeting: { label: 'Meeting notes', icon: '🗓️', module: 'meetings' },
  drawing: { label: 'Drawing', icon: '✏️', module: 'drawings' },
  link: { label: 'Link', icon: '🔗', module: 'links' },
  photo: { label: 'Photo', icon: '🖼️', module: 'gallery' },
  memory: { label: 'Memory', icon: '💭', module: 'memories' },
  document: { label: 'Document', icon: '📄', module: 'documents' },
  template: { label: 'Template', icon: '📋', module: 'templates' },
};

export const TEMPLATE_CATEGORIES = {
  comment: { label: 'Comment', icon: '💬' },
  email: { label: 'E-mail', icon: '✉️' },
  message: { label: 'Message', icon: '🗨️' },
  other: { label: 'Other', icon: '📄' },
};

export const MODULES = {
  notes: { label: 'Notes', icon: '📝', desc: 'Markdown notes with live preview, pasted images and rich link previews', view: 'notes' },
  todos: { label: 'To-dos', icon: '✅', desc: 'Task lists with due dates and priorities, split by work and leisure', view: 'todos' },
  meetings: { label: 'Meeting notes', icon: '🗓️', desc: 'Structured meeting template; AI pulls out action items', view: 'meetings' },
  drawings: { label: 'Drawings & handwriting', icon: '✏️', desc: 'Pen, highlighter and eraser with pressure support; sketch inside notes', view: 'drawings' },
  links: { label: 'Links', icon: '🔗', desc: 'Save links as clean Markdown with a preview card', view: 'links' },
  gallery: { label: 'Gallery', icon: '🖼️', desc: 'Drop or paste photos, browse them by month', view: 'gallery' },
  memories: { label: 'Memories', icon: '💭', desc: 'Moments with photos, date, place and mood, shown on a timeline', view: 'memories' },
  documents: { label: 'Documents', icon: '📄', desc: 'Store PDFs and other files with previews and notes', view: 'documents' },
  templates: { label: 'Templates', icon: '📋', desc: 'Reusable comments, e-mails and messages with fill-in {{placeholders}}, drafted by you or the AI', view: 'templates' },
  ai: { label: 'Local AI assistant', icon: '✨', desc: 'Chat, summaries, action items and auto-filing, using Ollama on this computer', view: null },
};

export const AREAS = {
  work: { label: 'Work', icon: '💼' },
  leisure: { label: 'Leisure', icon: '🌿' },
  personal: { label: 'Personal', icon: '🏠' },
};

const f = (name, icon, opts = {}) => ({ name, icon, ...opts });

export const TEMPLATES = {
  worklife: {
    name: 'Work & Life',
    desc: 'Keep work and leisure apart, with dedicated places for memories and documents.',
    folders: [
      f('Work', '💼', { area: 'work', children: [f('Meetings', '🗓️', { area: 'work' }), f('Projects', '🚀', { area: 'work' }), f('QA & Bugs', '🐞', { area: 'work' })] }),
      f('Leisure', '🌿', { area: 'leisure', children: [f('Ideas', '💡', { area: 'leisure' }), f('Travel', '✈️', { area: 'leisure' }), f('Reading & Watching', '📚', { area: 'leisure' })] }),
      f('Memories', '📸', { area: 'personal', view: 'gallery' }),
      f('Documents', '🗂️', { area: 'personal' }),
    ],
  },
  para: {
    name: 'PARA',
    desc: 'Projects, Areas, Resources, Archive: the classic way to organise by how actionable things are.',
    folders: [
      f('Projects', '🚀', { children: [f('Current project', '📌', { area: 'work' })] }),
      f('Areas', '🧭', { children: [f('Work', '💼', { area: 'work' }), f('Health', '🏃', { area: 'personal' }), f('Home', '🏠', { area: 'personal' })] }),
      f('Resources', '📚'),
      f('Archive', '🗄️'),
    ],
  },
  areas: {
    name: 'Life areas',
    desc: 'One folder per part of your life.',
    folders: [
      f('Work', '💼', { area: 'work' }), f('Home', '🏠', { area: 'personal' }), f('Health', '🏃', { area: 'personal' }),
      f('Money', '💶', { area: 'personal' }), f('Hobbies', '🎨', { area: 'leisure' }), f('Friends & Family', '❤️', { area: 'personal' }),
      f('Travel', '✈️', { area: 'leisure' }),
    ],
  },
  simple: {
    name: 'Simple',
    desc: 'A few folders by type of thing. Easy to grow later.',
    folders: [f('Notes', '📝'), f('Tasks', '✅'), f('Photos', '🖼️', { view: 'gallery' }), f('Files', '📁')],
  },
  blank: {
    name: 'Blank canvas',
    desc: 'Just an Inbox. Build the structure yourself.',
    folders: [],
  },
};

export const ACCENTS = ['#6d5efc', '#2f80ed', '#0f9d76', '#e5484d', '#f2994a', '#d6409f', '#4b5563'];

export function defaultSettings() {
  return {
    id: 'settings',
    kind: 'settings',
    template: 'worklife',
    modules: Object.fromEntries(Object.keys(MODULES).map((k) => [k, true])),
    appearance: { theme: 'system', accent: ACCENTS[0] },
    ai: { url: 'http://127.0.0.1:11434', model: '', visionModel: '' },
    security: { autoLockMinutes: 30 },
    setupDone: false,
  };
}

export function moduleOn(key) {
  return store.settings?.modules?.[key] !== false;
}

export function newFolder({ name, icon = '📁', parentId = null, area = null, view = 'list', color = null }) {
  const siblings = store.childFolders(parentId);
  return {
    id: uid(), kind: 'folder', name, icon, parentId, area, view, color,
    order: siblings.length ? Math.max(...siblings.map((s) => s.order ?? 0)) + 1 : 0,
    createdAt: Date.now(), updatedAt: Date.now(),
  };
}

export function ensureInbox() {
  if (!store.get('inbox')) {
    store.save({ id: 'inbox', kind: 'folder', name: 'Inbox', icon: '📥', parentId: null, system: true, order: -1, view: 'list', createdAt: Date.now() }, { immediate: true });
  }
}

export function createFoldersFromTemplate(folders, parentId = null) {
  for (const def of folders) {
    const folder = store.save(newFolder({ ...def, parentId }), { immediate: true, silent: true });
    if (def.children?.length) createFoldersFromTemplate(def.children, folder.id);
  }
}

const MEETING_TEMPLATE = `## Agenda
-

## Notes
-

## Decisions
-

## Action items
- [ ] `;

export function newItem(type, { folderId = 'inbox', ...fields } = {}) {
  const folder = store.get(folderId);
  const base = {
    id: uid(), kind: 'item', type, folderId, title: '', body: '', tags: [], pinned: false,
    area: folder?.area ?? null, createdAt: Date.now(), updatedAt: Date.now(),
  };
  const byType = {
    note: {},
    todo: { tasks: [] },
    meeting: { date: todayISO(), participants: '', body: MEETING_TEMPLATE },
    drawing: { drawing: null, thumb: null },
    link: { url: '', preview: null },
    photo: { blobId: null, thumb: null, date: todayISO(), caption: '' },
    memory: { date: todayISO(), place: '', mood: '', photos: [] },
    document: { blobId: null, fileName: '', mime: '', size: 0 },
    template: { category: 'other', subject: '' },
  };
  return { ...base, ...byType[type], ...fields };
}

// The title with any ~~strikethrough~~ markers, for places that can show them.
export function rawTitle(item) {
  if (item.title) return item.title;
  if (item.type === 'link') return item.preview?.title || item.url || 'Untitled link';
  if (item.type === 'document') return item.fileName || 'Untitled document';
  if (item.type === 'photo') return item.caption || 'Photo';
  const firstLine = (item.body || '').split('\n').find((l) => l.trim() && !/^#+\s*(agenda|notes)\s*$/i.test(l.trim()));
  return firstLine ? firstLine.replace(/^[#>*\-\s[\]x]+/i, '').slice(0, 80) : `Untitled ${TYPES[item.type]?.label.toLowerCase() ?? 'item'}`;
}

export const itemTitle = (item) => plainStrike(rawTitle(item));

export function itemSearchText(item) {
  return [item.title, item.subject, item.body, item.caption, item.place, item.participants, item.url, item.fileName, item.aiDescription,
    item.preview?.title, item.preview?.description, ...(item.tags ?? []), ...(item.tasks ?? []).map((t) => t.text)]
    .filter(Boolean).join('\n').toLowerCase();
}

// First image reference in an item, used as a card thumbnail.
export function itemThumb(item) {
  if (item.thumb) return item.thumb;
  if (item.type === 'memory' && item.photos?.length) return item.photos[0].thumb;
  if (item.type === 'link' && item.preview?.image) return `/api/blob/${item.preview.image}`;
  const m = (item.body || '').match(/!\[[^\]]*\]\((\/api\/blob\/b_[a-f0-9]{32})\)/);
  return m ? m[1] : null;
}

export function allTasks() {
  const out = [];
  for (const list of store.items().filter((i) => i.type === 'todo')) {
    for (const task of list.tasks ?? []) out.push({ task, list });
  }
  return out;
}
