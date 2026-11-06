import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillPlaceholders, findPlaceholders, mailtoUrl } from '../public/js/placeholders.js';

test('finds each placeholder once, in order, across subject and body', () => {
  assert.deepEqual(findPlaceholders('Re: {{issue}}', 'Hi {{ name }}, about {{issue}} and {{ticket id}}'), ['issue', 'name', 'ticket id']);
});

test('ignores text that is not a placeholder', () => {
  assert.deepEqual(findPlaceholders('{single} {{}} {{ }} {{a\nb}}', undefined, null), []);
});

test('fills values and tolerates spaces inside the braces', () => {
  assert.equal(fillPlaceholders('Hi {{name}} and {{ name }}', { name: 'Sam' }), 'Hi Sam and Sam');
});

test('leaves placeholders without a value visible', () => {
  assert.equal(fillPlaceholders('{{a}} {{b}}', { a: '1', b: '' }), '1 {{b}}');
});

test('treats values literally and does not expand placeholders inside them', () => {
  assert.equal(fillPlaceholders('{{a}} {{b}}', { a: '$& {{b}}', b: '2' }), '$& {{b}} 2');
});

test('does not resolve names from the object prototype', () => {
  assert.equal(fillPlaceholders('{{constructor}}', {}), '{{constructor}}');
});

test('encodes subject and body for a mailto link', () => {
  assert.equal(mailtoUrl({ subject: 'A & B', body: 'line 1\nline 2' }), 'mailto:?subject=A%20%26%20B&body=line%201%0Aline%202');
});
