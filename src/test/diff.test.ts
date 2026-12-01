import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptHunk, computeHunks, revertedLines, splitLines, Hunk } from '../diff';

/** Apply a hunk revert to the current text, the same way the editor edit does it. */
function revert(baseline: string, current: string, hunk: Hunk): string {
  const cur = splitLines(current);
  return [
    ...cur.slice(0, hunk.newIdx),
    ...revertedLines(baseline, current, hunk),
    ...cur.slice(hunk.newIdx + hunk.newCount),
  ].join('\n');
}

test('identical texts have no hunks', () => {
  assert.deepEqual(computeHunks('a\nb\n', 'a\nb\n'), []);
});

test('modified line is one hunk with both counts', () => {
  assert.deepEqual(computeHunks('a\nb\nc\n', 'a\nX\nc\n'), [
    { newIdx: 1, newCount: 1, oldIdx: 1, oldCount: 1 },
  ]);
});

test('insertion in the middle', () => {
  assert.deepEqual(computeHunks('a\nc\n', 'a\nb\nc\n'), [
    { newIdx: 1, newCount: 1, oldIdx: 1, oldCount: 0 },
  ]);
});

test('insertion at the start of the file', () => {
  assert.deepEqual(computeHunks('b\n', 'a\nb\n'), [
    { newIdx: 0, newCount: 1, oldIdx: 0, oldCount: 0 },
  ]);
});

test('deletion in the middle points at the line after the gap', () => {
  assert.deepEqual(computeHunks('a\nx\ny\nb\n', 'a\nb\n'), [
    { newIdx: 1, newCount: 0, oldIdx: 1, oldCount: 2 },
  ]);
});

test('empty baseline makes the whole file one addition', () => {
  const hunks = computeHunks('', 'a\nb\n');
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].newIdx, 0);
  assert.equal(hunks[0].newCount, 2); // 'a' and 'b'
  assert.equal(hunks[0].oldCount, 0);
});

test('reverting every hunk restores the baseline', () => {
  const base = 'one\ntwo\nthree\nfour\nfive\n';
  let cur = 'one\nTWO\nthree\nfour\nnew\nfive\n';
  let guard = 0;
  while (computeHunks(base, cur).length > 0) {
    assert.ok(guard++ < 20, 'revert loop did not converge');
    cur = revert(base, cur, computeHunks(base, cur)[0]);
  }
  assert.equal(cur, base);
});

test('accepting every hunk makes the baseline equal the current text', () => {
  const base = 'one\ntwo\nthree\nfour\n';
  const cur = 'ONE\ntwo\nthree\nfour\nfive\n';
  let newBase = base;
  let guard = 0;
  while (computeHunks(newBase, cur).length > 0) {
    assert.ok(guard++ < 20, 'accept loop did not converge');
    newBase = acceptHunk(newBase, cur, computeHunks(newBase, cur)[0]);
  }
  assert.equal(newBase, cur);
});

test('accepting one of two hunks keeps the other pending', () => {
  const base = 'a\nb\nc\nd\ne\n';
  const cur = 'A\nb\nc\nd\nE\n';
  const hunks = computeHunks(base, cur);
  assert.equal(hunks.length, 2);
  const newBase = acceptHunk(base, cur, hunks[0]);
  assert.equal(newBase, 'A\nb\nc\nd\ne\n');
  assert.deepEqual(computeHunks(newBase, cur), [
    { newIdx: 4, newCount: 1, oldIdx: 4, oldCount: 1 },
  ]);
});

test('accepting a deletion removes the lines from the baseline', () => {
  const base = 'a\nx\nb\n';
  const cur = 'a\nb\n';
  const [hunk] = computeHunks(base, cur);
  assert.equal(acceptHunk(base, cur, hunk), cur);
});

test('CRLF files are handled line by line', () => {
  const base = 'a\r\nb\r\n';
  const cur = 'a\r\nB\r\n';
  const hunks = computeHunks(base, cur);
  assert.equal(hunks.length, 1);
  assert.equal(revert(base, cur, hunks[0]), base);
});

import { applyPlan, planReplaceLines } from '../diff';

// CRLF is covered by the hunk tests above. At the very end of a CRLF file without a final newline,
// VS Code cannot address the "\r" that the line model keeps, so the exhaustive check uses LF text.
test('planReplaceLines matches the line model for every position', () => {
  const texts = ['a\nb\nc\n', 'a\nb\nc', 'x\n', 'only', ''];
  for (const text of texts) {
    const lines = splitLines(text);
    for (let start = 0; start <= lines.length; start++) {
      for (let end = start; end <= lines.length; end++) {
        for (const replacement of [[], ['Z'], ['Z', 'Y']]) {
          const expected = [...lines.slice(0, start), ...replacement, ...lines.slice(end)].join('\n');
          const got = applyPlan(text, planReplaceLines(text, start, end, replacement));
          const label = JSON.stringify({ text, start, end, replacement });
          assert.equal(got, expected, label);
        }
      }
    }
  }
});
