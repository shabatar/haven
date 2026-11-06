import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import { marked } from 'marked';
import { buildDocx } from '../public/js/docx.js';
import { itemMarkdown, safeFileName, tokensToText, withoutAttachments } from '../public/js/exportFormats.js';

const tokens = (md) => marked.lexer(md, { gfm: true, breaks: true });
const toText = (md) => tokensToText(tokens(md));
const BLOB = '/api/blob/b_0123456789abcdef0123456789abcdef';

function unzip(bytes) {
  const buffer = Buffer.from(bytes);
  const files = {};
  let at = 0;
  while (buffer.readUInt32LE(at) === 0x04034B50) {
    const method = buffer.readUInt16LE(at + 8);
    const size = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const extra = buffer.readUInt16LE(at + 28);
    const start = at + 30 + nameLength + extra;
    const data = buffer.subarray(start, start + size);
    files[buffer.toString('utf8', at + 30, at + 30 + nameLength)] = method ? inflateRawSync(data) : data;
    at = start + size;
  }
  return files;
}

const documentXml = async (md, options) => unzip(await buildDocx([tokens(md)], options))['word/document.xml'].toString();

test('an item becomes Markdown with its details, tasks and body', () => {
  const md = itemMarkdown({ type: 'todo', date: '2026-01-02', tags: ['a', 'b'], tasks: [{ text: 'Call', done: true, due: '2026-01-03' }, { text: 'Pay' }], body: 'Notes' }, 'My *list*');
  assert.equal(md, '# My \\*list\\*\n\n*Date:* 2026-01-02\n*Tags:* #a #b\n\n- [x] Call (due 2026-01-03)\n- [ ] Pay\n\nNotes');
});

test('attachments and links to other items are replaced when text leaves the vault', () => {
  assert.equal(withoutAttachments(`![Cat](${BLOB}) ![](${BLOB}) ![x](data:image/png;base64,AAAA)`), '[Image: Cat] [Image] [Image: x]');
  assert.equal(withoutAttachments(`[📎 a.pdf](${BLOB}) and [Other](#/item/123)`), '📎 a.pdf and Other');
  assert.equal(withoutAttachments('[Site](https://example.com) ![Remote](https://example.com/a.png)'), '[Site](https://example.com) ![Remote](https://example.com/a.png)');
});

test('plain text drops the Markdown but keeps structure and link addresses', () => {
  assert.equal(toText('# Title\n\nSome **bold** and *it* & `<code>`'), 'Title\n\nSome bold and it & <code>');
  assert.equal(toText('[Site](https://example.com) and <https://example.org>'), 'Site (https://example.com) and https://example.org');
  assert.equal(toText('[**Bold** site](https://example.com)'), 'Bold site (https://example.com)');
  assert.equal(toText('1. one\n2. two\n\n- a\n  - b\n- [x] done\n- [ ] open'), '1. one\n2. two\n\n- a\n  - b\n[x] done\n[ ] open');
  assert.equal(toText('| A | B |\n|---|---|\n| 1 | 2 |'), 'A\tB\n1\t2');
  assert.equal(toText('> quoted\n\n```\nx = 1\n```\n\n---'), '> quoted\n\nx = 1\n\n---');
  assert.equal(toText('one\ntwo'), 'one\ntwo');
});

test('file names are safe and never empty', () => {
  assert.equal(safeFileName('a/b:c?.md'), 'a-b-c-.md');
  assert.equal(safeFileName('../secret'), '-secret');
  assert.equal(safeFileName('...'), 'Haven export');
  assert.equal(safeFileName(''), 'Haven export');
});

test('a docx is a valid package with the expected parts', async () => {
  const files = unzip(await buildDocx([tokens('# Hi')]));
  assert.deepEqual(Object.keys(files), ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels']);
  assert.match(files['word/document.xml'].toString(), /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">Hi<\/w:t>/);
});

test('docx text is escaped and illegal characters are removed', async () => {
  const xml = await documentXml('a & b <c> "d"\u0001e');
  assert.match(xml, /a &amp; b/);
  assert.equal(xml.includes('\u0001'), false);
  assert.equal(xml.includes('<c>'), false);
});

test('docx formats text and only links to external addresses', async () => {
  const xml = await documentXml('**b** *i* ~~s~~ `c` [ok](https://example.com) [bad](javascript:alert(1)) [blob](/api/blob/x)');
  for (const part of ['<w:b/>', '<w:i/>', '<w:strike/>', 'InlineCode']) assert.ok(xml.includes(part), part);
  assert.equal(xml.match(/<w:hyperlink /g).length, 1);
  const files = unzip(await buildDocx([tokens('[ok](https://example.com?a=1&b=2)')]));
  assert.ok(files['word/_rels/document.xml.rels'].toString().includes('Target="https://example.com?a=1&amp;b=2" TargetMode="External"'));
});

test('each numbered list restarts, and lists, tasks and tables come through', async () => {
  const files = unzip(await buildDocx([tokens('1. a\n\ntext\n\n3. b\n\n- c\n  - d\n\n- [x] done\n\n| H |\n|---|\n| v |')]));
  const doc = files['word/document.xml'].toString();
  assert.ok(files['word/numbering.xml'].toString().includes('<w:startOverride w:val="3"/>'));
  assert.ok(doc.includes('<w:numId w:val="2"/>') && doc.includes('<w:numId w:val="3"/>'));
  assert.ok(doc.includes('<w:ilvl w:val="1"/>'), 'nested list');
  assert.ok(doc.includes('☑ '), 'task');
  assert.ok(doc.includes('<w:tbl>') && doc.includes('<w:tblHeader/>'), 'table');
});

test('table headers are bold, with run properties in the order Word requires', async () => {
  const xml = await documentXml('| **a** | `b` | [c](https://example.com) | d |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |');
  assert.ok(xml.includes('<w:rPr><w:rStyle w:val="InlineCode"/><w:b/></w:rPr>'));
  assert.ok(xml.includes('<w:rPr><w:rStyle w:val="Hyperlink"/><w:b/></w:rPr>'));
  assert.equal(xml.match(/<w:b\/>/g).length, 4);
});

test('docx embeds images scaled to the page and falls back to a placeholder', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const files = unzip(await buildDocx([tokens(`![big](${BLOB})\n\n![gone](/missing)\n\n![broken](/broken)`)], {
    loadImage: async (src) => {
      if (src === '/broken') throw new Error('nope');
      return src === BLOB ? { type: 'jpeg', width: 4000, height: 2000, bytes } : null;
    },
  }));
  const doc = files['word/document.xml'].toString();
  assert.deepEqual([...files['word/media/image1.jpeg']], [1, 2, 3]);
  assert.ok(doc.includes('<wp:extent cx="5731510" cy="2865755"/>'));
  assert.ok(doc.includes('[Image: gone]') && doc.includes('[Image: broken]'));
  assert.ok(files['[Content_Types].xml'].toString().includes('Extension="jpeg"'));
});

test('several documents are separated by page breaks', async () => {
  const xml = unzip(await buildDocx([tokens('one'), tokens('two'), tokens('three')]))['word/document.xml'].toString();
  assert.equal(xml.match(/w:type="page"/g).length, 2);
});

test('plain text keeps strikethrough markers, so deleted words do not read as current', () => {
  assert.equal(toText('Meet ~~Monday~~ Tuesday'), 'Meet ~~Monday~~ Tuesday');
  assert.equal(toText('~~a **b** c~~ d'), '~~a b c~~ d');
  assert.equal(toText('~~[Site](https://example.com)~~'), '~~Site (https://example.com)~~');
  assert.equal(toText('- [x] ~~done~~'), '[x] ~~done~~');
});
