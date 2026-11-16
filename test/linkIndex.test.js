import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractLinks, collectLinks } from '../public/js/linkIndex.js';

test('finds Markdown links, autolinks and bare addresses', () => {
  const md = 'See [The docs](https://a.example/docs "Docs") and <https://b.example>.\n- https://c.example/path?x=1, then more.\nAlso (https://d.example/page).';
  assert.deepEqual(extractLinks(md), [
    { url: 'https://a.example/docs', text: 'The docs' },
    { url: 'https://b.example', text: '' },
    { url: 'https://c.example/path?x=1', text: '' },
    { url: 'https://d.example/page', text: '' },
  ]);
});

test('skips images, code and non-web links', () => {
  const md = '![pic](https://img.example/a.png)\n`https://inline.example`\n```\nhttps://fenced.example\n```\n[mail](mailto:a@b.c) [note](#/item/x) /api/blob/b_1';
  assert.deepEqual(extractLinks(md), []);
});

test('each address is listed once, keeping a label if any copy has one', () => {
  assert.deepEqual(extractLinks('https://a.example\n[A site](https://a.example)'), [{ url: 'https://a.example', text: 'A site' }]);
  assert.deepEqual(extractLinks('[https://a.example](https://a.example)'), [{ url: 'https://a.example', text: '' }]);
  assert.deepEqual(extractLinks('[a \\[b\\]](https://a.example)'), [{ url: 'https://a.example', text: 'a [b]' }]);
});

test('collects links across items, newest item first', () => {
  const older = { id: '1', type: 'note', updatedAt: 1, body: 'https://shared.example and https://old.example' };
  const newer = { id: '2', type: 'todo', updatedAt: 2, body: '', tasks: [{ text: 'read https://shared.example' }] };
  const saved = { id: '3', type: 'link', updatedAt: 3, url: 'https://saved.example', body: 'about https://saved.example, see https://more.example' };
  const links = collectLinks([older, newer, saved]);
  assert.deepEqual(links.map((l) => [l.url, l.items.map((i) => i.id)]), [
    ['https://more.example', ['3']],
    ['https://shared.example', ['2', '1']],
    ['https://old.example', ['1']],
  ]);
});
