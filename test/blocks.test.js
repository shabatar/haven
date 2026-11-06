import assert from 'node:assert/strict';
import { test } from 'node:test';
import { marked } from 'marked';
import { joinBlocks, splitBlocks } from '../public/js/blocks.js';
import { escapeLineStart } from '../public/js/htmlToMarkdown.js';

const split = (md) => splitBlocks(md, marked.lexer(md, { gfm: true, breaks: true }));
const untouched = (s) => s.blocks.map((_, index) => ({ index }));

const NOTE = `

# Title
Text right under it
with a second line.



- one
- [x] two
  - nested

| a | b |
|---|---|
| 1 | 2 |

\`\`\`js
code();
\`\`\`
> quote

See [the docs][docs] and https://example.com
[docs]: https://example.com/docs

---
Last line without newline`;

test('a note with nothing edited is rebuilt exactly, odd spacing and link definitions included', () => {
  for (const md of [NOTE, '', '\n\n', 'one line', 'para\n\n\n\npara\n', '[a]: https://x.y\n\nonly a definition above']) {
    const s = split(md);
    assert.ok(s, md);
    assert.equal(joinBlocks(s, untouched(s)).markdown, md);
  }
});

test('only the edited block is rewritten', () => {
  const md = 'First   paragraph *kept*  as is\n\n\n\nSecond\n\n- a\n-   b\n';
  const s = split(md);
  const parts = untouched(s);
  parts[1] = { index: 1, markdown: 'Second, **edited**' };
  assert.equal(joinBlocks(s, parts).markdown, 'First   paragraph *kept*  as is\n\n\n\nSecond, **edited**\n\n- a\n-   b\n');
});

test('an edited block that directly follows another still gets a blank line before it', () => {
  const s = split('# Head\nText');
  assert.equal(joinBlocks(s, [{ index: 0 }, { index: 1, markdown: 'New text' }]).markdown, '# Head\n\nNew text');
});

test('removed blocks disappear, new ones are added, and link definitions survive', () => {
  const s = split('A\n\nB [x][d]\n\n[d]: https://d.example\n\nC\n');
  assert.equal(joinBlocks(s, [{ index: 0 }, { index: 2 }]).markdown, 'A\n\nC\n\n[d]: https://d.example\n');
  assert.equal(joinBlocks(s, [{ index: 0 }, { markdown: 'New' }, { index: 1 }, { index: 2 }]).markdown, 'A\n\nNew\n\nB [x][d]\n\n[d]: https://d.example\n\nC\n');
});

test('emptying a block removes it, and typing into an empty note works', () => {
  const s = split('A\n\nB\n');
  assert.equal(joinBlocks(s, [{ index: 0 }, { index: 1, markdown: '  ' }]).markdown, 'A\n');
  assert.equal(joinBlocks(split(''), [{ markdown: 'Hello' }]).markdown, 'Hello');
});

test('it reports where each block ends, for inserting after it', () => {
  const s = split('A\n\nB\n');
  const { markdown, ends } = joinBlocks(s, untouched(s));
  assert.deepEqual(ends.map((e) => markdown.slice(0, e).trimEnd()), ['A', 'A\n\nB']);
});

test('text that looks like Markdown at the start of a line stays text', () => {
  assert.equal(escapeLineStart('# not a heading\n- not a list\n1. not numbered\n> not a quote'), '\\# not a heading\n\\- not a list\n1\\. not numbered\n\\> not a quote');
  assert.equal(escapeLineStart('#tag, a-b, 3.5 and 1.x'), '#tag, a-b, 3.5 and 1.x');
});
