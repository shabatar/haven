// Maps a note's Markdown to its top-level blocks, so an edit in the preview only rewrites the blocks it touched.
// No DOM, so it can be tested directly.

// Finds each block's exact place in the source. Whatever lies between blocks (blank lines, link definitions) is kept as
// that block's `gap`. Returns null if the source cannot be mapped, and then the preview is not editable.
export function splitBlocks(source, tokens) {
  const blocks = [];
  let at = 0;
  let lead = '';
  for (const token of tokens) {
    if (token.type === 'space' || token.type === 'def' || !token.raw) continue; // link definitions stay as text between blocks
    const start = source.indexOf(token.raw, at);
    if (start === -1) return null;
    if (blocks.length) blocks.at(-1).gap = source.slice(at, start);
    else lead = source.slice(0, start);
    blocks.push({ token, start, end: start + token.raw.length, gap: '' });
    at = start + token.raw.length;
  }
  if (blocks.length) blocks.at(-1).gap = source.slice(at);
  else lead = source;
  return { source, lead, blocks };
}

// Rebuilds the source from the preview's parts, in their current order. A part is { index } for a block left as it was,
// or { index?, markdown } for an edited or new one. Untouched blocks keep their exact text.
// Returns the Markdown and, per part, where its content ends (so something can be inserted right after it).
export function joinBlocks({ source, lead, blocks }, parts) {
  let out = lead;
  let editedLast = false;
  const used = new Set();
  const ends = [];
  for (const part of parts) {
    if (part.markdown === undefined) {
      const b = blocks[part.index];
      used.add(part.index);
      out += source.slice(b.start, b.end);
      ends.push(out.length);
      out += b.gap;
      editedLast = false;
      continue;
    }
    const md = part.markdown.trim();
    const gap = part.index !== undefined && !used.has(part.index) ? blocks[part.index].gap.replace(/^\s+/, '') : '';
    if (part.index !== undefined) used.add(part.index);
    if (!md && !gap) { ends.push(out.length); editedLast = true; continue; }
    if (out.trim() && !out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
    if (md) { out += md; ends.push(out.length); out += `\n\n${gap}`; } else { ends.push(out.length); out += gap; }
    editedLast = true;
  }
  // A deleted block takes no link definitions with it: other text may still use them.
  blocks.forEach((b, i) => {
    if (used.has(i) || !b.gap.trim()) return;
    out = `${out.replace(/\s*$/, '\n\n')}${b.gap.trim()}\n`;
    editedLast = true;
  });
  if (editedLast) out = out.replace(/\s+$/, '') + (source.endsWith('\n') && out.trim() ? '\n' : '');
  return { markdown: out, ends };
}
