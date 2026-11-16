// Converts HTML into clean Markdown: pasted rich text (web pages, Google Docs, Word, email) and edits made in the preview.

export function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, meta, link, title, noscript').forEach((n) => n.remove());
  return tidy(convertChildren(doc.body, { listDepth: 0 }));
}

// For live nodes, such as a block edited in the preview. Reads checkbox state from the elements themselves.
export function nodesToMarkdown(nodes) {
  return tidy([...nodes].map((n) => convert(n, { listDepth: 0 })).join(''));
}

const tidy = (md) => md.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();

// Text that would start a heading, quote or list at the start of a line is escaped, so it stays text.
export function escapeLineStart(text) {
  // "1." is escaped as "1\.", the others with a backslash in front.
  return text.replace(/^([ \t]*)(#{1,6}(?=\s|$)|>|[-+](?=\s)|\d+(?=[.)]\s))/gm,
    (_, space, mark) => (/^\d/.test(mark) ? `${space}${mark}\\` : `${space}\\${mark}`));
}

function convertChildren(node, ctx) {
  return [...node.childNodes].map((c) => convert(c, ctx)).join('');
}

function inline(node, ctx) {
  return convertChildren(node, ctx).replace(/\s*\n\s*/g, ' ');
}

function wrap(text, mark) {
  const t = text.trim();
  if (!t) return text;
  const lead = text.match(/^\s*/)[0];
  const trail = text.match(/\s*$/)[0];
  return `${lead}${mark}${t}${mark}${trail}`;
}

// Text of a code block, where line breaks may be <br> or <div> elements after editing.
function codeText(node) {
  let out = '';
  for (const c of node.childNodes) {
    if (c.nodeType === Node.TEXT_NODE) out += c.data;
    else if (c.nodeName === 'BR') out += '\n';
    else if (c.nodeType === Node.ELEMENT_NODE) out += (/^(DIV|P)$/.test(c.nodeName) && out && !out.endsWith('\n') ? '\n' : '') + codeText(c);
  }
  return out;
}

// Attachments and links to other items are kept; other relative addresses mean nothing outside the page they came from.
const KEEP_HREF = /^(https?:|mailto:|#\/|\/api\/blob\/)/i;
const KEEP_SRC = /^(https?:|\/api\/blob\/|data:image\/)/i;

function list(node, ctx) {
  const tag = node.tagName.toLowerCase();
  const indent = '  '.repeat(ctx.listDepth);
  const start = tag === 'ol' ? Number(node.getAttribute('start')) || 1 : 1;
  const lines = [];
  let n = 0;
  for (const child of node.children) {
    // A list directly inside a list (as some editors indent) belongs to the item before it.
    if (child.tagName === 'UL' || child.tagName === 'OL') {
      lines.push(list(child, { ...ctx, listDepth: ctx.listDepth + 1 }).replace(/^\n+|\n+$/g, ''));
      continue;
    }
    if (child.tagName !== 'LI') continue;
    const checkbox = child.querySelector(':scope > input[type=checkbox], :scope > p:first-child > input[type=checkbox]');
    const marker = tag === 'ol' ? `${start + n}.` : '-';
    n++;
    const task = checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : '';
    const body = convertChildren(child, { ...ctx, listDepth: ctx.listDepth + 1 }).trim().replace(/\n{2,}/g, '\n');
    lines.push(`${indent}${marker} ${task}${body}`);
  }
  return `\n${ctx.listDepth ? '' : '\n'}${lines.join('\n')}\n${ctx.listDepth ? '' : '\n'}`;
}

// A bare address with text typed straight after it gets angle brackets, or the text would become part of the address.
function bareLink(node, url) {
  const next = node.nextSibling?.textContent?.[0];
  return next && !/[\s.,;:!?)\]'"]/.test(next) ? `<${url}>` : url;
}

function convert(node, ctx) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent.replace(/\s+/g, ' ').replace(/([\\*_`~<[\]])/g, '\\$1');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  // Display-only additions, such as a link's fetched title, are not part of the note.
  if (node.dataset?.annotation !== undefined) return '';
  // Things shown in place of Markdown, such as link cards, carry their own source.
  if (node.dataset?.md !== undefined) return `\n\n${node.dataset.md}\n\n`;
  const tag = node.tagName.toLowerCase();
  const style = node.getAttribute('style') ?? '';

  switch (tag) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const text = inline(node, ctx).trim();
      return text ? `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n` : '';
    }
    case 'p': case 'div': case 'section': case 'article': case 'header': case 'footer': case 'main': {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `\n\n${escapeLineStart(inner)}\n\n` : '';
    }
    case 'br': return '  \n';
    case 'hr': return '\n\n---\n\n';
    case 'strong': case 'b':
      // Google Docs wraps a whole paste in <b style="font-weight:normal">, which is not bold.
      if (/font-weight:\s*(normal|400)/.test(style)) return convertChildren(node, ctx);
      return wrap(convertChildren(node, ctx), '**');
    case 'em': case 'i': return wrap(convertChildren(node, ctx), '*');
    case 's': case 'del': case 'strike': return wrap(convertChildren(node, ctx), '~~');
    case 'code': {
      if (node.closest('pre')) return node.textContent;
      const text = node.textContent;
      return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
    }
    case 'pre': {
      const code = node.querySelector('code');
      const lang = code?.className.match(/language-([\w+-]+)/)?.[1] ?? '';
      return `\n\n\`\`\`${lang}\n${codeText(node).replace(/\n$/, '')}\n\`\`\`\n\n`;
    }
    case 'blockquote': return `\n\n${convertChildren(node, ctx).trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
    case 'a': {
      const href = node.getAttribute('href') ?? '';
      // A bare address shown in a readable form is saved as it was typed.
      if (node.dataset?.bare) return bareLink(node, node.dataset.bare);
      const text = inline(node, ctx).trim();
      if (!KEEP_HREF.test(href)) return text;
      // A link shown as its own address stays a bare address, as it was typed.
      if (/^https?:\/\/[^\s<>]+$/i.test(href) && node.textContent.trim() === href) return bareLink(node, href);
      return text ? `[${text}](${href.replace(/\)/g, '%29').replace(/ /g, '%20')})` : href;
    }
    case 'img': {
      const src = node.getAttribute('src') ?? '';
      return KEEP_SRC.test(src) ? `![${(node.getAttribute('alt') ?? '').replace(/[[\]]/g, '')}](${src})` : '';
    }
    case 'input': return ''; // task checkboxes are read by their list item
    case 'ul': case 'ol': return list(node, ctx);
    case 'table': {
      const rows = [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => inline(td, ctx).trim().replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const cols = Math.max(...rows.map((r) => r.length));
      const fmt = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
      return `\n\n${fmt(rows[0])}\n| ${Array(cols).fill('---').join(' | ')} |\n${rows.slice(1).map(fmt).join('\n')}\n\n`;
    }
    case 'span': {
      // Google Docs encodes bold, italic and strikethrough in inline styles.
      let out = convertChildren(node, ctx);
      if (/font-weight:\s*(bold|[6-9]00)/.test(style)) out = wrap(out, '**');
      if (/font-style:\s*italic/.test(style)) out = wrap(out, '*');
      if (/text-decoration[^;]*line-through/.test(style)) out = wrap(out, '~~');
      return out;
    }
    default:
      return convertChildren(node, ctx);
  }
}
