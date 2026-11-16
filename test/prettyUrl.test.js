import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prettyUrl } from '../public/js/prettyUrl.js';

const label = (u) => { const p = prettyUrl(u); return `${p.site} | ${p.label}`; };

test('known sites get their name and the useful part of the address', () => {
  assert.equal(label('https://github.com/anthropics/claude-code'), 'GitHub | anthropics/claude-code');
  assert.equal(label('https://github.com/anthropics/claude-code/issues/123'), 'GitHub | anthropics/claude-code #123');
  assert.equal(label('https://github.com/a/b/pull/7'), 'GitHub | a/b PR #7');
  assert.equal(label('https://github.com/a/b/blob/main/src/app.js'), 'GitHub | a/b › src/app.js');
  assert.equal(label('https://en.wikipedia.org/wiki/Alan_Turing'), 'Wikipedia | Alan Turing');
  assert.equal(label('https://stackoverflow.com/questions/1234/how-to-exit-vim'), 'Stack Overflow | How to exit vim');
  assert.equal(label('https://www.reddit.com/r/cooking/comments/abc123/best_pasta_recipe/'), 'Reddit | r/cooking · Best pasta recipe');
  assert.equal(label('https://docs.google.com/document/d/1AbCdEf/edit'), 'Google Docs | ');
  assert.equal(label('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'YouTube | Video');
  assert.equal(label('https://team.youtrack.cloud/issue/HAV-42/Links-look-ugly'), 'YouTrack | HAV-42 Links look ugly');
});

test('other sites read words from the path', () => {
  assert.equal(label('https://example.com/'), 'example.com | ');
  assert.equal(label('https://www.example.com/blog/2024/10/my-first-post.html'), 'example.com | My first post');
  assert.equal(label('https://medium.com/@me/why-local-first-matters-3f2a9c8d1e0b'), 'Medium | Why local first matters');
  assert.equal(label('https://shop.example/products/12345'), 'shop.example | Products');
  assert.equal(label('https://example.com/files/annual-report.pdf'), 'example.com | Annual report (PDF)');
  assert.equal(label('https://example.com/search?q=green+tea'), 'example.com | Search: green tea');
  assert.equal(label('https://example.com/docs/api'), 'example.com | Docs › Api');
  assert.equal(label('https://example.com/caf%C3%A9-menu'), 'example.com | Café menu');
});

test('not a web address', () => {
  assert.equal(prettyUrl('mailto:a@b.c'), null);
  assert.equal(prettyUrl('nope'), null);
});
