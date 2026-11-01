// Pure Markdown helpers for smart paste: split a note into heading sections and blocks,
// place new content into sections and rebuild the note. No DOM, so the AI never rewrites
// text it was not asked to touch: existing lines are only ever moved, never regenerated.

const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST_RE = /^([-*+]|\d+[.)])\s/;
// Empty template lines such as "-" or "- [ ] " (meeting template).
const PLACEHOLDER_RE = /^\s*([-*+]|[-*+] \[ \]|\d+[.)])\s*$/;

// Section 0 is everything before the first heading (heading: null).
export function parseSections(md) {
  const sections = [{ heading: null, level: 0, title: '', lines: [] }];
  let fence = false;
  for (const line of String(md ?? '').split('\n')) {
    if (FENCE_RE.test(line)) fence = !fence;
    const m = !fence && line.match(HEADING_RE);
    if (m && m[2]) sections.push({ heading: line, level: m[1].length, title: m[2], lines: [] });
    else sections.at(-1).lines.push(line);
  }
  return sections;
}

export function joinSections(sections) {
  return sections.flatMap((s) => (s.heading === null ? s.lines : [s.heading, ...s.lines])).join('\n');
}

export function headingLevel(sections) {
  const counts = {};
  for (const s of sections) if (s.level) counts[s.level] = (counts[s.level] ?? 0) + 1;
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return best ? Number(best[0]) : 2;
}

// Drops empty template lines, leaving fenced code alone.
function withoutPlaceholders(lines) {
  let fence = false;
  return lines.filter((line) => {
    if (FENCE_RE.test(line)) fence = !fence;
    return fence || !PLACEHOLDER_RE.test(line);
  });
}

const trimBlankEnd = (lines) => { while (lines.length && !lines.at(-1).trim()) lines.pop(); return lines; };

// Appends Markdown to a section, replacing empty template placeholders and keeping lists contiguous.
export function appendToSection(section, markdown) {
  const add = String(markdown ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
  if (!add) return;
  const lines = trimBlankEnd(withoutPlaceholders(section.lines));
  const last = lines.at(-1);
  if (section.heading !== null && !lines.length) lines.push('');
  else if (last !== undefined && !(LIST_RE.test(last.trim()) && LIST_RE.test(add.trimStart()))) lines.push('');
  lines.push(...add.split('\n'), '');
  section.lines = lines;
}

export function newSection(title, level) {
  return { heading: `${'#'.repeat(level)} ${title.replace(/^#+\s*/, '').trim()}`, level, title: title.trim(), lines: [] };
}

// Applies [{ section: index | null, newHeading, markdown }] to a note and returns the new Markdown.
export function placeIntoNote(md, placements) {
  const sections = parseSections(md);
  const level = headingLevel(sections);
  const created = new Map();
  for (const p of placements) {
    let target = Number.isInteger(p.section) ? sections[p.section] : null;
    if (!target && p.newHeading?.trim()) {
      const key = p.newHeading.trim().toLowerCase();
      target = sections.find((s) => s.title.toLowerCase() === key) ?? created.get(key);
      if (!target) {
        target = newSection(p.newHeading, level);
        created.set(key, target);
        // Keep a blank line between the previous content and the new heading.
        const prev = sections.at(-1);
        trimBlankEnd(prev.lines);
        if (prev.lines.length || prev.heading !== null) prev.lines.push('');
        sections.push(target);
      }
    }
    appendToSection(target ?? sections[sections.length > 1 ? sections.length - 1 : 0], p.markdown);
  }
  return joinSections(sections).replace(/^\n+/, '');
}

// Splits section lines into movable blocks: top-level list items (with their nested lines),
// paragraphs, tables and fenced code. Empty template placeholders are dropped.
export function splitBlocks(lines) {
  const blocks = [];
  let cur = null;
  let fence = false;
  const flush = () => { if (cur) blocks.push(cur.join('\n').replace(/\s+$/, '')); cur = null; };
  for (const [i, line] of lines.entries()) {
    if (fence) {
      cur.push(line);
      if (FENCE_RE.test(line)) { fence = false; flush(); }
      continue;
    }
    if (FENCE_RE.test(line)) { flush(); cur = [line]; fence = true; continue; }
    if (!line.trim()) {
      // A blank line inside a list item ("- a", "", "  - b") does not end it.
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (cur && LIST_RE.test(cur[0]) && next && /^\s/.test(next)) cur.push(line);
      else flush();
      continue;
    }
    if (LIST_RE.test(line)) { flush(); cur = [line]; continue; }
    if (cur && /^\s/.test(line)) { cur.push(line); continue; }
    if (cur && line.startsWith('|') && cur[0].startsWith('|')) { cur.push(line); continue; }
    if (cur && !LIST_RE.test(cur[0]) && !cur[0].startsWith('|')) { cur.push(line); continue; }
    flush();
    cur = [line];
  }
  flush();
  return blocks.filter((b) => b.trim() && !PLACEHOLDER_RE.test(b));
}

export function noteBlocks(md) {
  const sections = parseSections(md);
  const blocks = [];
  sections.forEach((s, si) => splitBlocks(s.lines).forEach((text) => blocks.push({ id: `b${blocks.length + 1}`, section: si, text })));
  return { sections, blocks };
}

function joinBlocks(texts) {
  let out = '';
  texts.forEach((t, i) => {
    if (i) out += LIST_RE.test(texts[i - 1]) && LIST_RE.test(t) ? '\n' : '\n\n';
    out += t;
  });
  return out;
}

// Rebuilds a note from an AI-proposed layout [{ section: index | null, heading, blocks: [ids] }].
// Every original block appears exactly once: unknown ids are ignored, duplicates dropped and
// anything the model forgot goes back to its original section. Text is never rewritten.
export function rearrangeNote(md, layout) {
  const { sections, blocks } = noteBlocks(md);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const used = new Set();
  const level = headingLevel(sections);
  const out = []; // { src: section index | null, heading, blocks: [] }
  const findOut = (src, title) => out.find((o) => (src !== null && o.src === src) || (title && o.title?.toLowerCase() === title.toLowerCase()));

  for (const entry of Array.isArray(layout) ? layout : []) {
    let src = Number.isInteger(entry.section) && sections[entry.section] ? entry.section : null;
    const title = String(entry.heading ?? '').replace(/^#+\s*/, '').trim();
    if (src === null && title) {
      const idx = sections.findIndex((s) => s.title.toLowerCase() === title.toLowerCase());
      if (idx >= 0) src = idx;
    }
    if (src === null && !title) continue;
    let target = findOut(src, src === null ? title : null);
    if (!target) {
      target = src !== null
        ? { src, heading: sections[src].heading, title: sections[src].title, blocks: [] }
        : { src: null, heading: newSection(title, level).heading, title, blocks: [] };
      out.push(target);
    }
    for (const id of entry.blocks ?? []) {
      const b = byId.get(String(id));
      if (b && !used.has(b.id)) { used.add(b.id); target.blocks.push(b); }
    }
  }

  // Forgotten blocks go home; sections the model left out keep their place relative to the end.
  for (const b of blocks) {
    if (used.has(b.id)) continue;
    let target = findOut(b.section, null);
    if (!target) { target = { src: b.section, heading: sections[b.section].heading, title: sections[b.section].title, blocks: [] }; out.push(target); }
    target.blocks.push(b);
  }
  sections.forEach((s, i) => { if (i > 0 && !findOut(i, null)) out.push({ src: i, heading: s.heading, title: s.title, blocks: [] }); });

  // The untitled top part always stays first.
  out.sort((a, b) => (a.src === 0 ? -1 : b.src === 0 ? 1 : 0));
  const parts = [];
  for (const o of out) {
    const body = joinBlocks(o.blocks.map((b) => b.text));
    if (o.src === 0 || o.heading === null) { if (body) parts.push(body); continue; }
    if (!body && o.src === null) continue;
    parts.push(body ? `${o.heading}\n\n${body}` : o.heading);
  }
  const moved = blocks.filter((b) => {
    const home = out.find((o) => o.blocks.includes(b));
    return home && home.src !== b.section;
  }).length;
  return { markdown: `${parts.join('\n\n')}\n`, moved, total: blocks.length };
}

// How much of the source made it into the output: words and every URL, number and e-mail.
export function coverage(source, output) {
  const norm = (s) => String(s ?? '').toLowerCase();
  const out = norm(output);
  const words = [...new Set(norm(source).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]{3,}/gu) ?? [])];
  const missingWords = words.filter((w) => !out.includes(w));
  const exact = [...new Set(String(source ?? '').match(/https?:\/\/[^\s<>()\]]+|[\w.+-]+@[\w-]+\.[\w.]+|\b\d[\d.,:/-]*\d\b/g) ?? [])];
  const missingExact = exact.filter((x) => !out.includes(norm(x)));
  return {
    ratio: words.length ? 1 - missingWords.length / words.length : 1,
    missingWords: missingWords.slice(0, 12),
    missingExact: missingExact.slice(0, 8),
  };
}
