// DOM helpers, formatting, modals and toasts shared by every view.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const uid = () => crypto.randomUUID();

// Asks the app shell to re-render the current page.
export const refreshView = () => window.dispatchEvent(new CustomEvent('haven:refresh'));

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

// Local calendar date, optionally some days ahead.
export function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function fmtDate(value, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!value) return '';
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return d.toLocaleDateString(undefined, opts);
}

export function relTime(ts) {
  const diff = (Date.now() - ts) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} d ago`;
  return fmtDate(ts);
}

export function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export const isUrl = (s) => /^https?:\/\/[^\s]+$/i.test(s.trim());

// Saved or AI-suggested URLs are untrusted: only these schemes may become clickable links.
export const safeHref = (url) => (/^(https?:|mailto:)/i.test(String(url ?? '').trim()) ? String(url).trim() : '#');

export async function readClipboard() {
  try { return await navigator.clipboard.readText(); } catch { return ''; }
}

// ---- toasts -------------------------------------------------------------------

export function toast(message, { action, onAction, timeout = 3500, error = false } = {}) {
  const root = document.getElementById('toast-root');
  const el = h('div', { class: `toast${error ? ' error' : ''}` }, h('span', {}, message),
    action && h('button', { class: 'link-btn', onclick: () => { onAction?.(); el.remove(); } }, action));
  root.append(el);
  setTimeout(() => el.remove(), timeout);
}

// ---- overlays -----------------------------------------------------------------

// Every open modal, palette and lightbox, so locking the vault can close them properly.
const openOverlays = new Set();

export function trackOverlay(close) {
  openOverlays.add(close);
  return () => openOverlays.delete(close);
}

export function closeOverlays() {
  for (const close of [...openOverlays]) close(null);
}

// ---- modals -------------------------------------------------------------------

export function modal({ title, body, actions = [], wide = false, onClose }) {
  const root = document.getElementById('modal-root');
  let closed = false;
  const close = (value) => {
    if (closed) return;
    closed = true;
    untrack();
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.(value);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(null); };
  const footer = h('div', { class: 'modal-actions' }, actions.map((a) =>
    h('button', { class: a.primary ? 'btn primary' : a.danger ? 'btn danger' : 'btn', onclick: () => a.onClick ? a.onClick(close) : close(a.value) }, a.label)));
  const box = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => close(null) }, '✕')),
    h('div', { class: 'modal-body' }, body),
    actions.length ? footer : null);
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(null); } }, box);
  root.append(overlay);
  const untrack = trackOverlay(close);
  document.addEventListener('keydown', onKey);
  setTimeout(() => { if (!box.contains(document.activeElement)) box.querySelector('input, textarea, select, button.primary')?.focus(); }, 30);
  return { close, box };
}

export function confirmDialog(message, { title = 'Are you sure?', confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    modal({
      title,
      body: h('p', {}, message),
      actions: [{ label: 'Cancel', value: false }, { label: confirmLabel, value: true, primary: !danger, danger }],
      onClose: (v) => resolve(Boolean(v)),
    });
  });
}

export function promptDialog(title, { value = '', placeholder = '', label = '' } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', value, placeholder });
    const m = modal({
      title,
      body: h('div', { class: 'field' }, label && h('label', {}, label), input),
      actions: [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, onClick: (close) => close(input.value.trim() || null) }],
      onClose: resolve,
    });
    // The Enter is used up here, or it also lands in the field that gets focus back when the dialog closes.
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); m.close(input.value.trim() || null); } });
  });
}

// Small dropdown menu anchored to an element.
export function popupMenu(anchor, items) {
  document.querySelectorAll('.popup-menu').forEach((m) => m.remove());
  const menu = h('div', { class: 'popup-menu' }, items.filter(Boolean).map((it) => it === '-' ? h('hr') :
    h('button', { class: `menu-item${it.danger ? ' danger' : ''}`, disabled: it.disabled, onclick: () => { menu.remove(); it.onClick(); } },
      it.icon && h('span', { class: 'menu-icon' }, it.icon), it.label)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mr = menu.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - mr.height - 8)}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - mr.width - 8))}px`;
  setTimeout(() => document.addEventListener('mousedown', function off(e) {
    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off); }
  }), 0);
  return menu;
}

// Resize an image file to a small JPEG data URL for fast grids.
export async function makeThumbnail(source, maxSize = 480) {
  const img = await loadImage(source);
  if (typeof source !== 'string') URL.revokeObjectURL(img.src);
  const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = h('canvas', { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.78);
}

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const src = typeof source === 'string' ? source : URL.createObjectURL(source);
    img.onload = () => resolve(img);
    img.onerror = () => {
      if (src !== source) URL.revokeObjectURL(src);
      reject(new Error('Could not load image'));
    };
    img.src = src;
  });
}
