import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTaskInput, describeDue } from '../public/js/dates.js';

const NOW = new Date(2026, 10, 4, 12); // Wednesday 4 Nov 2026

const cases = [
  ['Call mum fri !', { text: 'Call mum', due: '2026-11-06', priority: 'high' }],
  ['Pay rent by 1 dec', { text: 'Pay rent', due: '2026-12-01', priority: 'normal' }],
  ['Review PR tomorrow !low', { text: 'Review PR', due: '2026-11-05', priority: 'low' }],
  ['Water plants today', { text: 'Water plants', due: '2026-11-04', priority: 'normal' }],
  ['Renew passport in 2 weeks', { text: 'Renew passport', due: '2026-11-18', priority: 'normal' }],
  ['Book dentist next week', { text: 'Book dentist', due: '2026-11-09', priority: 'normal' }],
  ['File taxes 2027-01-15', { text: 'File taxes', due: '2027-01-15', priority: 'normal' }],
  ['Send card 3 jan', { text: 'Send card', due: '2027-01-03', priority: 'normal' }],
  ['Just some words', { text: 'Just some words', due: null, priority: 'normal' }],
];

for (const [input, expected] of cases) {
  test(`parses "${input}"`, () => assert.deepEqual(parseTaskInput(input, NOW), expected));
}

test('a date in the past of this year rolls over to next year', () => {
  assert.equal(parseTaskInput('Do thing on 1 feb', NOW).due, '2027-02-01');
});

test('describes nearby due dates in words', () => {
  assert.equal(describeDue('2026-11-04', '2026-11-04'), 'Today');
  assert.equal(describeDue('2026-11-05', '2026-11-04'), 'Tomorrow');
  assert.equal(describeDue('', '2026-11-04'), '');
});
