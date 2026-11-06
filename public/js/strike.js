// Strikethrough for text fields, using Markdown's ~~markers~~. The text functions need no DOM, so they can be tested directly.

const SPAN = /~~(?=\S)(.+?)(?<=\S)~~/g;
// Keeps a line's list, task, quote or heading marker outside the strike, or Markdown stops seeing it.
const LINE = /^(\s*(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?)(.*?)(\s*)$/;
// Table rows, code fences and rules have no text that a strike could wrap.
const NOT_TEXT = /^\s*(?:\||```|~~~|(?:-\s*){3,}$)/;

const isStruck = (text) => text.length > 4 && text.startsWith('~~') && text.endsWith('~~') && !text.slice(2, -2).includes('~~');

// Strikes every line of the text, or removes the strike if all of it is already struck.
export function toggleStrike(text) {
  const lines = text.split('\n').map((line) => (NOT_TEXT.test(line) ? null : line.match(LINE)));
  const content = lines.filter((m) => m?.[2]);
  if (!content.length) return text;
  const remove = content.every((m) => isStruck(m[2]));
  return text.split('\n').map((line, i) => {
    const m = lines[i];
    if (!m?.[2]) return line;
    const inner = remove ? m[2].slice(2, -2) : `~~${m[2].replaceAll('~~', '')}~~`;
    return `${m[1]}${inner}${m[3]}`;
  }).join('\n');
}

// Splits text for display: [{ text, strike }]. A marker left without its pair (a cut-off preview) is dropped.
export function strikeParts(text) {
  const source = String(text ?? '');
  const parts = [];
  let at = 0;
  const plain = (s) => { const t = s.replaceAll('~~', ''); if (t) parts.push({ text: t, strike: false }); };
  for (const m of source.matchAll(SPAN)) {
    plain(source.slice(at, m.index));
    parts.push({ text: m[1], strike: true });
    at = m.index + m[0].length;
  }
  plain(source.slice(at));
  return parts;
}

export const plainStrike = (text) => strikeParts(text).map((p) => p.text).join('');

// Where the strike toggle applies when nothing is selected: the struck span under the cursor, else the whole line.
function rangeAtCursor(value, cursor) {
  const start = value.lastIndexOf('\n', cursor - 1) + 1;
  const newline = value.indexOf('\n', cursor);
  const end = newline === -1 ? value.length : newline;
  for (const m of value.slice(start, end).matchAll(SPAN)) {
    const from = start + m.index;
    if (cursor >= from && cursor <= from + m[0].length) return [from, from + m[0].length];
  }
  return [start, end];
}

// The result of pressing the strike control, as { value, start, end } for the new selection.
export function strikeEdit(value, selectionStart, selectionEnd) {
  const [start, end] = selectionStart === selectionEnd ? rangeAtCursor(value, selectionStart) : [selectionStart, selectionEnd];
  if (value.slice(start - 2, start) === '~~' && value.slice(end, end + 2) === '~~') {
    return { value: value.slice(0, start - 2) + value.slice(start, end) + value.slice(end + 2), start: start - 2, end: end - 2 };
  }
  if (start === end) {
    return { value: `${value.slice(0, start)}~~text~~${value.slice(end)}`, start: start + 2, end: start + 6 };
  }
  // Spaces stay outside the markers: "~~word ~~" is not a strike in Markdown.
  const selected = value.slice(start, end);
  const lead = selected.match(/^[ \t]*/)[0].length;
  const trail = selected.slice(lead).match(/[ \t]*$/)[0].length;
  const inner = selected.slice(lead, selected.length - trail);
  const next = toggleStrike(inner);
  return { value: value.slice(0, start + lead) + next + value.slice(end - trail), start: start + lead, end: start + lead + next.length };
}

export function applyStrike(field) {
  const edit = strikeEdit(field.value, field.selectionStart, field.selectionEnd);
  field.focus();
  field.value = edit.value;
  field.setSelectionRange(edit.start, edit.end);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

// The physical key, so ⌘⇧X also works on other keyboard layouts.
export const isStrikeKey = (e) => (e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyX';

export function strikeable(field) {
  field.addEventListener('keydown', (e) => {
    if (!isStrikeKey(e)) return;
    e.preventDefault();
    applyStrike(field);
  });
  return field;
}

export const strikeNodes = (text) => strikeParts(text).map((part) => {
  if (!part.strike) return part.text;
  const del = document.createElement('del');
  del.textContent = part.text;
  return del;
});
