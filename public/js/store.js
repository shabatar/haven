// In-memory copy of the decrypted vault with debounced write-back to the server.

import { api } from './api.js';
import { toast } from './util.js';

const objects = new Map();
const listeners = new Set();
const pending = new Map(); // id -> timeout
const statusListeners = new Set();
const writes = new Map(); // id -> last write, so writes of one object reach the server in order
const SAVE_DELAY = 600;
const KEEPALIVE_LIMIT = 60_000; // browsers reject keepalive requests with larger bodies
let inFlight = 0;
let lastError = null;

function emit(change) {
  for (const fn of listeners) fn(change);
}

// 'saving' while anything is queued or in flight, 'error' if the last write failed, otherwise 'saved'.
function emitStatus() {
  const status = pending.size || inFlight ? 'saving' : lastError ? 'error' : 'saved';
  for (const fn of statusListeners) fn(status, lastError);
}

function write(id) {
  pending.delete(id);
  const next = (writes.get(id) ?? Promise.resolve()).then(() => send(id));
  writes.set(id, next);
  next.finally(() => { if (writes.get(id) === next) writes.delete(id); });
  return next;
}

async function send(id) {
  const obj = objects.get(id);
  if (!obj) { emitStatus(); return; }
  inFlight++;
  emitStatus();
  try {
    await api(`/api/objects/${id}`, { method: 'PUT', body: obj });
    lastError = null;
  } catch (err) {
    lastError = err.message;
    toast(`Could not save: ${err.message}`, { error: true });
  } finally {
    inFlight--;
    emitStatus();
  }
}

export const store = {
  async load() {
    const { objects: list } = await api('/api/objects');
    objects.clear();
    for (const o of list) objects.set(o.id, o);
    emit({ type: 'load' });
  },

  clear() {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
    objects.clear();
    lastError = null;
  },

  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },

  get(id) { return objects.get(id); },

  get settings() { return objects.get('settings'); },

  folders() { return [...objects.values()].filter((o) => o.kind === 'folder'); },

  items({ trashed = false } = {}) {
    return [...objects.values()].filter((o) => o.kind === 'item' && Boolean(o.trashedAt) === trashed);
  },

  childFolders(parentId = null) {
    return this.folders().filter((f) => (f.parentId ?? null) === parentId).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
  },

  itemsIn(folderId) {
    return this.items().filter((i) => i.folderId === folderId);
  },

  folderPath(folderId) {
    const parts = [];
    let f = objects.get(folderId);
    while (f) { parts.unshift(f); f = objects.get(f.parentId); }
    return parts;
  },

  descendantFolderIds(folderId) {
    const out = [folderId];
    for (const child of this.childFolders(folderId)) out.push(...this.descendantFolderIds(child.id));
    return out;
  },

  // Saves are applied locally at once and written to the vault shortly after.
  save(obj, { immediate = false, silent = false } = {}) {
    obj.updatedAt = Date.now();
    objects.set(obj.id, obj);
    clearTimeout(pending.get(obj.id));
    if (immediate) write(obj.id);
    else pending.set(obj.id, setTimeout(() => write(obj.id), SAVE_DELAY));
    emitStatus();
    if (!silent) emit({ type: 'save', id: obj.id, kind: obj.kind });
    return obj;
  },

  async saveNow(obj) {
    obj.updatedAt = Date.now();
    objects.set(obj.id, obj);
    clearTimeout(pending.get(obj.id));
    pending.delete(obj.id);
    await api(`/api/objects/${obj.id}`, { method: 'PUT', body: obj });
    emit({ type: 'save', id: obj.id, kind: obj.kind });
    return obj;
  },

  async remove(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    const obj = objects.get(id);
    objects.delete(id);
    await api(`/api/objects/${id}`, { method: 'DELETE' });
    emit({ type: 'remove', id, kind: obj?.kind });
  },

  async flush() {
    const ids = [...pending.keys()];
    await Promise.all(ids.map((id) => { clearTimeout(pending.get(id)); return write(id); }));
  },

  flushOnUnload() {
    for (const id of pending.keys()) {
      const body = JSON.stringify(objects.get(id));
      fetch(`/api/objects/${id}`, {
        method: 'PUT', keepalive: body.length < KEEPALIVE_LIMIT, credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-haven': '1' },
        body,
      });
    }
  },
};
