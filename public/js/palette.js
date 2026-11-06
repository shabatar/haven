// Command palette (⌘K): jump to items and folders, run actions, search by keyword and by meaning.

import { h, debounce, trackOverlay } from './util.js';
import { store } from './store.js';
import { semanticSearch } from './api.js';
import { TYPES, itemTitle, rawTitle, itemSearchText, moduleOn } from './model.js';
import { useTemplate } from './templates.js';
import { strikeNodes } from './strike.js';

let open = null;

function fuzzy(text, query) {
  const t = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  if (t.startsWith(q)) return 3;
  if (t.includes(q)) return 2;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

export function semanticThreshold(results) {
  const top = results[0]?.score ?? 0;
  return results.filter((r) => r.score >= 0.53 && r.score >= top - 0.1);
}

export function openPalette({ actions }) {
  if (open) { open.close(); return; }
  const input = h('input', { class: 'palette-input', placeholder: 'Search notes, jump to a folder, or type a command…', spellcheck: false });
  const list = h('div', { class: 'palette-list', role: 'listbox' });
  const footer = h('div', { class: 'palette-foot' }, h('span', {}, h('kbd', {}, '↑↓'), ' navigate'), h('span', {}, h('kbd', {}, '↵'), ' open'), h('span', {}, h('kbd', {}, 'esc'), ' close'));
  const box = h('div', { class: 'palette' }, h('div', { class: 'palette-search' }, h('span', { class: 'palette-glass' }, '⌕'), input), list, footer);
  const overlay = h('div', { class: 'overlay palette-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, box);
  document.getElementById('modal-root').append(overlay);

  let results = [];
  let active = 0;
  let semantic = [];
  let semanticFor = '';

  function close() {
    fetchSemantic.cancel();
    untrack();
    overlay.remove();
    open = null;
  }
  open = { close };
  const untrack = trackOverlay(close);

  function itemEntry(item, hint) {
    const folder = store.get(item.folderId);
    return {
      group: hint ?? 'Items', icon: TYPES[item.type]?.icon ?? '📄', label: itemTitle(item), display: strikeNodes(rawTitle(item)),
      hint: folder ? `${folder.icon ?? '📁'} ${folder.name}` : '',
      run: () => { if (item.type === 'template') useTemplate(item); else location.hash = `#/item/${item.id}`; },
    };
  }

  function compute() {
    const q = input.value.trim();
    const out = [];
    const items = store.items();
    if (!q) {
      out.push(...[...items].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6).map((i) => itemEntry(i, 'Recent')));
      out.push(...actions.filter((a) => a.featured).map((a) => ({ ...a, group: 'Actions' })));
    } else {
      const words = q.toLowerCase().split(/\s+/);
      const matched = items
        .map((item) => {
          const title = itemTitle(item).toLowerCase();
          const text = itemSearchText(item);
          if (!words.every((w) => text.includes(w) || title.includes(w))) return null;
          return { item, score: (title.startsWith(words[0]) ? 4 : 0) + words.filter((w) => title.includes(w)).length * 2 + item.updatedAt / 1e14 };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);
      out.push(...matched.map(({ item }) => itemEntry(item)));
      if (semanticFor === q) {
        const seen = new Set(matched.map((m) => m.item.id));
        out.push(...semantic.filter((r) => !seen.has(r.id)).map((r) => store.get(r.id)).filter((i) => i && !i.trashedAt).slice(0, 5).map((i) => itemEntry(i, 'Related by meaning')));
      }
      out.push(...store.folders().map((f) => ({ f, s: fuzzy(f.name, q) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 5)
        .map(({ f }) => ({ group: 'Folders', icon: f.icon ?? '📁', label: store.folderPath(f.id).map((p) => p.name).join(' / '), run: () => { location.hash = `#/folder/${f.id}`; } })));
      out.push(...actions.filter((a) => !a.hidden).map((a) => ({ a, s: Math.max(fuzzy(a.label, q), ...(a.keywords ?? []).map((k) => fuzzy(k, q))) })).filter((x) => x.s >= 2 || (x.s && q.length > 2)).sort((a, b) => b.s - a.s).slice(0, 6)
        .map(({ a }) => ({ ...a, group: 'Actions' })));
      out.push({ group: 'More', icon: '🔎', label: `Search everywhere for “${q}”`, run: () => { location.hash = `#/search?q=${encodeURIComponent(q)}`; } });
      if (moduleOn('notes')) out.push({ group: 'More', icon: '📝', label: `New note “${q}”`, run: () => actions.find((a) => a.id === 'new-note-titled')?.run(q) });
    }
    results = out;
    active = Math.min(active, Math.max(0, results.length - 1));
    render();
  }

  function render() {
    let lastGroup = null;
    const rows = [];
    results.forEach((r, i) => {
      if (r.group !== lastGroup) { rows.push(h('div', { class: 'palette-group' }, r.group)); lastGroup = r.group; }
      rows.push(h('div', {
        class: `palette-row${i === active ? ' active' : ''}`, role: 'option',
        onmousemove: () => { if (active !== i) { active = i; render(); } },
        onclick: () => choose(i),
      }, h('span', { class: 'palette-icon' }, r.icon), h('span', { class: 'palette-label' }, r.display ?? r.label), r.hint && h('span', { class: 'palette-hint' }, r.hint),
      r.shortcut && h('kbd', {}, r.shortcut)));
    });
    list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'palette-empty' }, 'No matches')]));
    list.querySelector('.palette-row.active')?.scrollIntoView({ block: 'nearest' });
  }

  function choose(i) {
    const r = results[i];
    if (!r) return;
    close();
    r.run();
  }

  const fetchSemantic = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 3 || !moduleOn('ai')) return;
    const res = await semanticSearch(q, 12).catch(() => ({ results: [] }));
    if (input.value.trim() !== q || !open) return;
    semantic = semanticThreshold(res.results ?? []);
    semanticFor = q;
    compute();
  }, 250);

  input.addEventListener('input', () => { active = 0; compute(); fetchSemantic(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % Math.max(1, results.length); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + results.length) % Math.max(1, results.length); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  compute();
  setTimeout(() => input.focus(), 0);
}
