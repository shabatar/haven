// {{placeholders}} in saved templates: finding them and filling them in. No DOM, so it can be tested directly.

const PLACEHOLDER = /\{\{\s*([^{}\s](?:[^{}\n]*[^{}\s])?)\s*\}\}/g;

// Distinct placeholder names across the given texts, in order of first appearance.
export function findPlaceholders(...texts) {
  const names = new Set();
  for (const text of texts) for (const m of String(text ?? '').matchAll(PLACEHOLDER)) names.add(m[1]);
  return [...names];
}

// Placeholders without a value stay visible as {{name}}, so a forgotten one is noticed before sending.
export function fillPlaceholders(text, values = {}) {
  return String(text ?? '').replace(PLACEHOLDER, (whole, name) => (Object.hasOwn(values, name) && values[name]) || whole);
}

export function mailtoUrl({ subject = '', body = '' }) {
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
