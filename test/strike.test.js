import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainStrike, strikeEdit, strikeParts, toggleStrike } from '../public/js/strike.js';

test('strike toggles on and off', () => {
  assert.equal(toggleStrike('old'), '~~old~~');
  assert.equal(toggleStrike('~~old~~'), 'old');
});

test('list, task, quote and heading markers stay outside the strike', () => {
  const text = '- one\n- [x] two\n3. three\n> four\n## five\n  - six';
  const struck = '- ~~one~~\n- [x] ~~two~~\n3. ~~three~~\n> ~~four~~\n## ~~five~~\n  - ~~six~~';
  assert.equal(toggleStrike(text), struck);
  assert.equal(toggleStrike(struck), text);
});

test('blank lines, tables, fences and rules are left alone', () => {
  assert.equal(toggleStrike('a\n\nb'), '~~a~~\n\n~~b~~');
  assert.equal(toggleStrike('| a | b |\n```\n---\nc'), '| a | b |\n```\n---\n~~c~~');
  assert.equal(toggleStrike('   '), '   ');
});

test('a partly struck line becomes fully struck, without nested markers', () => {
  assert.equal(toggleStrike('a ~~b~~ c'), '~~a b c~~');
  assert.equal(toggleStrike('~~a~~ b ~~c~~'), '~~a b c~~');
});

const edit = (marked) => {
  const start = marked.indexOf('[');
  const end = marked.indexOf(']') - 1;
  const r = strikeEdit(marked.replace('[', '').replace(']', ''), start, end);
  return `${r.value.slice(0, r.start)}[${r.value.slice(r.start, r.end)}]${r.value.slice(r.end)}`;
};

test('the selection is struck, and pressing again removes it', () => {
  assert.equal(edit('a [b] c'), 'a [~~b~~] c');
  assert.equal(edit('a [~~b~~] c'), 'a [b] c');
  assert.equal(edit('a ~~[b]~~ c'), 'a [b] c');
});

test('spaces around a selection stay outside the markers', () => {
  assert.equal(edit('a[ b ]c'), 'a [~~b~~] c');
});

test('with no selection, it applies to the struck span under the cursor or the line', () => {
  assert.equal(edit('one\n- tw[]o\nthree'), 'one\n[- ~~two~~]\nthree');
  assert.equal(edit('a ~~b[]b~~ c'), 'a [bb] c');
  assert.equal(edit('[]'), '~~[text]~~');
});

test('text is split for display, and a marker with no pair is dropped', () => {
  assert.deepEqual(strikeParts('a ~~b~~ c'), [{ text: 'a ', strike: false }, { text: 'b', strike: true }, { text: ' c', strike: false }]);
  assert.equal(plainStrike('~~a~~ and ~~b'), 'a and b');
  assert.equal(plainStrike('5 ~ 6 ~ 7'), '5 ~ 6 ~ 7');
  assert.deepEqual(strikeParts(undefined), []);
});
