// Finds the web links written inside notes and other items, so the Links page can list them all.

const MD_LINK = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*<?(https?:\/\/[^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gi;
const BARE_URL = /\bhttps?:\/\/[^\s<>()[\]{}"'`]+/gi;
const TRAILING = /[.,;:!?*_~]+$/;

// Code is not prose: links shown inside code blocks or `code` are examples, not things to visit.
const withoutCode = (md) => md.replace(/^(\s*)(```|~~~)[^\n]*\n[\s\S]*?(\n\1\2[^\n]*|$)/gm, '\n').replace(/`[^`\n]*`/g, ' ');

// [{ url, text }] in the order they appear, once per address. `text` is the link's own label, or '' for a bare address.
export function extractLinks(markdown) {
  const found = new Map();
  const add = (url, text = '') => {
    const clean = url.replace(TRAILING, '');
    if (!found.has(clean)) found.set(clean, { url: clean, text: '' });
    const label = text.replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();
    if (label && label !== clean && !found.get(clean).text) found.get(clean).text = label;
  };
  const rest = withoutCode(String(markdown ?? '')).replace(MD_LINK, (_, bang, text, url) => {
    if (!bang) add(url, text);
    return ' ';
  });
  for (const [url] of rest.matchAll(BARE_URL)) add(url);
  return [...found.values()];
}

// One entry per address across all items, newest first: { url, text, items }.
export function collectLinks(items) {
  const byUrl = new Map();
  const sorted = [...items].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const item of sorted) {
    const text = [item.body, item.caption, ...(item.tasks ?? []).map((t) => t.text)].filter(Boolean).join('\n\n');
    for (const link of extractLinks(text)) {
      if (item.type === 'link' && link.url === item.url) continue; // a saved link already has its own card
      const entry = byUrl.get(link.url) ?? byUrl.set(link.url, { url: link.url, text: '', items: [] }).get(link.url);
      if (!entry.text && link.text) entry.text = link.text;
      if (!entry.items.includes(item)) entry.items.push(item);
    }
  }
  return [...byUrl.values()];
}
