import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverage, joinSections, noteBlocks, parseSections, placeIntoNote, rearrangeNote } from '../public/js/sections.js';

const MEETING = '## Agenda\n-\n\n## Notes\n-\n\n## Action items\n- [ ] ';

const NOTE = `Intro line

## Ideas
- idea one
- buy milk
  - semi-skimmed

Some paragraph
continues here.

## Shopping
- eggs

\`\`\`
## not a heading


still code
\`\`\``;

test('parsing and joining is lossless, and fenced code is not a heading', () => {
  const sections = parseSections(NOTE);
  assert.equal(joinSections(sections), NOTE);
  assert.deepEqual(sections.map((s) => s.title), ['', 'Ideas', 'Shopping']);
});

test('placing content replaces template placeholders and keeps lists together', () => {
  const out = placeIntoNote(MEETING, [
    { section: 2, markdown: '- first' },
    { section: 2, markdown: '- second' },
    { section: 3, markdown: '- [ ] do it' },
  ]);
  assert.match(out, /## Notes\n\n- first\n- second\n/);
  assert.match(out, /## Action items\n\n- \[ \] do it/);
  assert.match(out, /## Agenda\n-\n/);
});

test('new headings are created once and reuse existing titles', () => {
  const out = placeIntoNote(MEETING, [
    { section: null, newHeading: 'Links', markdown: '- a' },
    { section: null, newHeading: 'links', markdown: '- b' },
    { section: null, newHeading: 'notes', markdown: '- c' },
  ]);
  assert.equal(out.match(/## Links/gi).length, 1);
  assert.match(out, /## Links\n\n- a\n- b/);
  assert.match(out, /## Notes\n\n- c/);
});

test('placing content leaves existing code blocks untouched', () => {
  const out = placeIntoNote(NOTE, [{ section: 1, markdown: '- added' }]);
  assert.ok(out.includes('## not a heading\n\n\nstill code'));
  const dash = '## A\n```\n-\n```';
  assert.ok(placeIntoNote(dash, [{ section: 1, markdown: 'text' }]).includes('```\n-\n```'));
});

test('blocks keep nested list lines and code together', () => {
  const { blocks } = noteBlocks(NOTE);
  assert.deepEqual(blocks.map((b) => b.id), ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  assert.equal(blocks[2].text, '- buy milk\n  - semi-skimmed');
  assert.ok(blocks[5].text.startsWith('```'));
  assert.equal(noteBlocks('- a\n\n  - nested\n\nnext').blocks.length, 2);
});

test('rearranging moves blocks without losing or rewording anything', () => {
  const { markdown, moved, total } = rearrangeNote(NOTE, [
    { section: 1, blocks: ['b2', 'b4'] },
    { section: 2, blocks: ['b3', 'b5', 'b3', 'unknown'] }, // duplicate and invented ids; b6 forgotten
  ]);
  assert.equal(moved, 1);
  assert.equal(total, 6);
  for (const b of noteBlocks(NOTE).blocks) assert.equal(markdown.split(b.text).length, 2, b.text);
  assert.match(markdown, /## Shopping\n\n- buy milk\n {2}- semi-skimmed\n- eggs/);
  assert.ok(markdown.startsWith('Intro line'));
});

test('rearranging survives nonsense from the model', () => {
  for (const layout of [null, 'x', [], [{}], [{ section: 99, blocks: ['b1'] }], [{ section: 1, blocks: 'b1' }].slice(0, 0)]) {
    const { markdown } = rearrangeNote(NOTE, layout);
    for (const b of noteBlocks(NOTE).blocks) assert.ok(markdown.includes(b.text));
  }
});

test('rearranging can add a section but drops it if empty', () => {
  const withNew = rearrangeNote(NOTE, [{ heading: 'Groceries', blocks: ['b3', 'b5'] }]).markdown;
  assert.match(withNew, /## Groceries\n\n- buy milk/);
  assert.ok(!rearrangeNote(NOTE, [{ heading: 'Empty', blocks: [] }]).markdown.includes('Empty'));
});

test('coverage flags missing links, numbers and e-mails', () => {
  const c = coverage('Call Bob at 555-1234, mail bob@x.io, see https://a.io/x please', 'Call Bob https://a.io/x');
  assert.ok(c.missingExact.includes('555-1234'));
  assert.ok(c.missingExact.includes('bob@x.io'));
  assert.ok(!c.missingExact.includes('https://a.io/x'));
  assert.ok(c.ratio < 1);
  assert.equal(coverage('', 'anything').ratio, 1);
});
