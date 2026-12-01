'use strict';
// The extension (src/snapshots.ts) and the hook must agree on where a snapshot lives.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

test('extension and hook use the same snapshot file name', () => {
  process.env.CDIFF_DIR = '/tmp/cdiff-path-check';
  const hook = require('../hooks/claude-pre-edit.js');
  const ext = require('../out/snapshots.js');
  const file = '/some/where/file.yaml';
  assert.equal(ext.snapshotFileFor(file), hook.snapshotFileFor(file));
  assert.equal(ext.snapshotDirectory(), path.join('/tmp/cdiff-path-check', 'snapshots'));
});
