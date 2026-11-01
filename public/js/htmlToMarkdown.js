// Converts pasted rich text (web pages, Google Docs, Word, email) into clean Markdown.

export function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, meta, link, title, noscript').forEach((n) => n.remove());
  const md = convertChildren(doc.body, { listDepth: 0 });
  return md.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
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

function convert(node, ctx) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent.replace(/\s+/g, ' ').replace(/([*_`[\]])/g, '\\$1');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  const style = node.getAttribute('style') ?? '';

  switch (tag) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return `\n\n${'#'.repeat(Number(tag[1]))} ${inline(node, ctx).trim()}\n\n`;
    case 'p': case 'div': case 'section': case 'article': case 'header': case 'footer': case 'main': {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `\n\n${inner}\n\n` : '';
    }
    case 'br': return '  \n';
    case 'hr': return '\n\n---\n\n';
    case 'strong': case 'b': return wrap(convertChildren(node, ctx), '**');
    case 'em': case 'i': return wrap(convertChildren(node, ctx), '*');
    case 's': case 'del': case 'strike': return wrap(convertChildren(node, ctx), '~~');
    case 'code': return node.closest('pre') ? node.textContent : `\`${node.textContent}\``;
    case 'pre': return `\n\n\`\`\`\n${node.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`;
    case 'blockquote': return `\n\n${convertChildren(node, ctx).trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
    case 'a': {
      const href = node.getAttribute('href') ?? '';
      const text = inline(node, ctx).trim();
      if (!/^(https?:|mailto:)/i.test(href)) return text;
      return text ? `[${text}](${href})` : href;
    }
    case 'img': {
      const src = node.getAttribute('src') ?? '';
      return /^https?:/i.test(src) ? `![${node.getAttribute('alt') ?? ''}](${src})` : '';
    }
    case 'ul': case 'ol': {
      const items = [...node.children].filter((c) => c.tagName === 'LI');
      const indent = '  '.repeat(ctx.listDepth);
      const lines = items.map((li, i) => {
        const checkbox = li.querySelector(':scope > input[type=checkbox]');
        const marker = tag === 'ol' ? `${i + 1}.` : '-';
        const task = checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : '';
        const body = convertChildren(li, { ...ctx, listDepth: ctx.listDepth + 1 }).trim().replace(/\n{2,}/g, '\n');
        return `${indent}${marker} ${task}${body}`;
      });
      return `\n${ctx.listDepth ? '' : '\n'}${lines.join('\n')}\n${ctx.listDepth ? '' : '\n'}`;
    }
    case 'table': {
      const rows = [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => inline(td, ctx).trim().replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const cols = Math.max(...rows.map((r) => r.length));
      const fmt = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
      return `\n\n${fmt(rows[0])}\n| ${Array(cols).fill('---').join(' | ')} |\n${rows.slice(1).map(fmt).join('\n')}\n\n`;
    }
    case 'span': {
      // Google Docs encodes bold/italic in inline styles.
      let out = convertChildren(node, ctx);
      if (/font-weight:\s*(bold|[6-9]00)/.test(style)) out = wrap(out, '**');
      if (/font-style:\s*italic/.test(style)) out = wrap(out, '*');
      return out;
    }
    default:
      return convertChildren(node, ctx);
  }
}
