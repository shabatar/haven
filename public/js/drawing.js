// Vector drawing / handwriting canvas. Strokes are stored as points with pressure,
// so drawings stay sharp at any size and can be erased stroke by stroke.

import { h, modal } from './util.js';

const WIDTH = 1600;
const COLORS = ['#1f2328', '#e5484d', '#2f80ed', '#0f9d76', '#f2994a', '#8e4ec6', '#ffffff'];
const SIZES = { pen: [2, 4, 8], highlighter: [16, 28, 40], eraser: [12, 24, 48] };

export function emptyDrawing() {
  return { width: WIDTH, height: 1000, background: 'blank', strokes: [] };
}

export function createDrawingEditor({ data, onChange }) {
  const doc = structuredClone(data ?? emptyDrawing());
  const state = { tool: 'pen', color: COLORS[0], sizeIndex: 1, penOnly: false };
  const undoStack = [];
  const redoStack = [];
  let current = null;

  const canvas = h('canvas', { class: 'draw-canvas' });
  const ctx = canvas.getContext('2d');
  const wrap = h('div', { class: 'draw-wrap' }, canvas);

  const changed = () => { render(); onChange?.(doc); };
  const snapshot = () => { undoStack.push(JSON.stringify(doc.strokes)); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; };

  // ---- toolbar ----
  const toolBtn = (tool, label, title) => h('button', { class: 'tool-btn', dataset: { tool }, title, onclick: () => { state.tool = tool; syncToolbar(); } }, label);
  const sizeBtns = [0, 1, 2].map((i) => h('button', { class: 'tool-btn size-btn', title: 'Stroke size', onclick: () => { state.sizeIndex = i; syncToolbar(); } },
    h('span', { class: 'size-dot', style: { width: `${4 + i * 5}px`, height: `${4 + i * 5}px` } })));
  const colorBtns = COLORS.map((c) => h('button', { class: 'swatch', style: { background: c }, title: c, onclick: () => { state.color = c; if (state.tool === 'eraser') state.tool = 'pen'; syncToolbar(); } }));
  const bgSelect = h('select', { class: 'select small', title: 'Paper', onchange: (e) => { doc.background = e.target.value; changed(); } },
    ['blank', 'lined', 'grid', 'dots'].map((b) => h('option', { value: b, selected: doc.background === b }, b[0].toUpperCase() + b.slice(1))));
  const penOnly = h('label', { class: 'check small', title: 'Ignore finger/palm touches; draw with stylus or mouse only' },
    h('input', { type: 'checkbox', onchange: (e) => { state.penOnly = e.target.checked; } }), 'Pen only');

  const toolbar = h('div', { class: 'draw-toolbar' },
    h('div', { class: 'tool-group' }, toolBtn('pen', '🖊️', 'Pen'), toolBtn('highlighter', '🖍️', 'Highlighter'), toolBtn('eraser', '🧽', 'Eraser (removes whole strokes)')),
    h('div', { class: 'tool-group' }, sizeBtns),
    h('div', { class: 'tool-group' }, colorBtns),
    h('div', { class: 'tool-group' },
      h('button', { class: 'tool-btn', title: 'Undo (⌘Z)', onclick: undo }, '↶'),
      h('button', { class: 'tool-btn', title: 'Redo (⇧⌘Z)', onclick: redo }, '↷'),
      h('button', { class: 'tool-btn', title: 'Add more space', onclick: () => { doc.height += 600; resize(); changed(); } }, '⤓'),
      h('button', { class: 'tool-btn', title: 'Clear page', onclick: () => { if (doc.strokes.length) { snapshot(); doc.strokes = []; changed(); } } }, '🗑️')),
    h('div', { class: 'tool-group' }, bgSelect, penOnly));

  function syncToolbar() {
    toolbar.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === state.tool));
    sizeBtns.forEach((b, i) => b.classList.toggle('active', i === state.sizeIndex));
    colorBtns.forEach((b, i) => b.classList.toggle('active', COLORS[i] === state.color && state.tool !== 'eraser'));
    canvas.style.cursor = state.tool === 'eraser' ? 'cell' : 'crosshair';
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(doc.strokes));
    doc.strokes = JSON.parse(undoStack.pop());
    changed();
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(doc.strokes));
    doc.strokes = JSON.parse(redoStack.pop());
    changed();
  }

  // ---- input ----
  const toDoc = (e) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * doc.width, ((e.clientY - r.top) / r.height) * doc.height,
      e.pointerType === 'mouse' ? 0.5 : (e.pressure || 0.5)];
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (state.penOnly && e.pointerType === 'touch') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    snapshot();
    const p = toDoc(e);
    if (state.tool === 'eraser') { current = { erasing: true }; eraseAt(p); return; }
    current = { tool: state.tool, color: state.color, size: SIZES[state.tool][state.sizeIndex], points: [p] };
    doc.strokes.push(current);
    render();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    const events = e.getCoalescedEvents?.() ?? [e];
    if (current.erasing) { events.forEach((ev) => eraseAt(toDoc(ev))); return; }
    for (const ev of events) current.points.push(toDoc(ev));
    render();
  });
  const end = () => {
    if (!current) return;
    if (!current.erasing) current.points = current.points.map(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100]);
    current = null;
    changed();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  function eraseAt([x, y]) {
    const r = SIZES.eraser[state.sizeIndex];
    const before = doc.strokes.length;
    doc.strokes = doc.strokes.filter((s) => !s.points.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < (r + s.size / 2) ** 2));
    if (doc.strokes.length !== before) render();
  }

  const onKey = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    }
  };
  document.addEventListener('keydown', onKey);

  // ---- rendering ----
  function resize() {
    const cssWidth = wrap.clientWidth || 800;
    const scale = cssWidth / doc.width;
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${doc.height * scale}px`;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(doc.height * scale * dpr);
    render();
  }

  function render() {
    const s = canvas.width / doc.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paint(ctx, doc, s);
  }

  const ro = new ResizeObserver(() => resize());
  ro.observe(wrap);
  syncToolbar();
  requestAnimationFrame(resize);

  return {
    el: h('div', { class: 'draw-editor' }, toolbar, wrap),
    getData: () => doc,
    toDataURL: (maxWidth = doc.width, type = 'image/png') => exportImage(doc, maxWidth, type),
    destroy: () => { ro.disconnect(); document.removeEventListener('keydown', onKey); },
  };
}

function paint(ctx, doc, scale) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, doc.width * scale, doc.height * scale);
  ctx.save();
  ctx.scale(scale, scale);
  drawPaper(ctx, doc);
  for (const stroke of doc.strokes) drawStroke(ctx, stroke);
  ctx.restore();
}

function drawPaper(ctx, doc) {
  const step = 48;
  ctx.strokeStyle = '#dfe3ea';
  ctx.fillStyle = '#c9ced8';
  ctx.lineWidth = 1;
  if (doc.background === 'lined') {
    for (let y = step * 2; y < doc.height; y += step) line(ctx, 0, y, doc.width, y);
  } else if (doc.background === 'grid') {
    for (let y = step; y < doc.height; y += step) line(ctx, 0, y, doc.width, y);
    for (let x = step; x < doc.width; x += step) line(ctx, x, 0, x, doc.height);
  } else if (doc.background === 'dots') {
    for (let y = step; y < doc.height; y += step) for (let x = step; x < doc.width; x += step) ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  }
}

function line(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawStroke(ctx, stroke) {
  const pts = stroke.points;
  if (!pts.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = stroke.size;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const width = (p) => stroke.size * (0.35 + p * 1.3);
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], width(pts[0][2]) / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  // Smooth with quadratic curves through segment midpoints; width follows pressure.
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = i > 1 ? mid(pts[i - 2], pts[i - 1]) : pts[0];
    const [x1, y1] = mid(pts[i - 1], pts[i]);
    ctx.lineWidth = width((pts[i - 1][2] + pts[i][2]) / 2);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(pts[i - 1][0], pts[i - 1][1], x1, y1);
    ctx.stroke();
  }
  const last = pts[pts.length - 1];
  if (pts.length > 1) {
    ctx.lineWidth = width(last[2]);
    ctx.beginPath();
    ctx.moveTo(...mid(pts[pts.length - 2], last));
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
  }
  ctx.restore();
}

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

// Crops to the drawn content (plus margin) so exported sketches have no huge empty space.
export function exportImage(doc, maxWidth = doc.width, type = 'image/png') {
  let maxY = 0;
  for (const s of doc.strokes) for (const [, y] of s.points) maxY = Math.max(maxY, y + s.size);
  const height = Math.max(200, Math.min(doc.height, maxY + 40));
  const scale = Math.min(1, maxWidth / doc.width);
  const canvas = h('canvas', { width: Math.round(doc.width * scale), height: Math.round(height * scale) });
  paint(canvas.getContext('2d'), { ...doc, height }, scale);
  return canvas.toDataURL(type, 0.8);
}

export function dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const mime = head.match(/data:([^;]+)/)[1];
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

// Modal sketch pad used from inside notes; resolves to a PNG Blob or null.
export function sketchDialog() {
  return new Promise((resolve) => {
    const editor = createDrawingEditor({ data: { ...emptyDrawing(), height: 800 } });
    modal({
      title: 'Sketch',
      wide: true,
      body: editor.el,
      actions: [
        { label: 'Cancel', value: null },
        { label: 'Insert sketch', primary: true, onClick: (close) => close(editor.getData().strokes.length ? dataUrlToBlob(editor.toDataURL(1200)) : null) },
      ],
      onClose: (v) => { editor.destroy(); resolve(v); },
    });
  });
}
