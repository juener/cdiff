'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const hookPath = path.resolve(__dirname, '..', 'hooks', 'claude-pre-edit.js');

function setup() {
  const dir = fs.mkdtempSync(path.join(process.env.CDIFF_TEST_DIR || os.tmpdir(), 'cdiff-hook-'));
  process.env.CDIFF_DIR = path.join(dir, 'cache');
  return dir;
}

function runHook(cwd, filePath) {
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd, tool_input: { file_path: filePath } });
  execFileSync(process.execPath, [hookPath], { input, env: process.env });
}

test('snapshot of an existing file holds its content before the edit', () => {
  const dir = setup();
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'one\ntwo\n');
  const { takeSnapshot, snapshotFileFor } = require(hookPath);
  assert.equal(takeSnapshot({ cwd: dir, tool_input: { file_path: 'a.txt' } }), true);
  const snap = JSON.parse(fs.readFileSync(snapshotFileFor(file), 'utf8'));
  assert.equal(snap.base, 'one\ntwo\n');
  assert.equal(snap.created, false);
  assert.equal(snap.path, file);
});

test('a second edit keeps the first baseline', () => {
  const dir = setup();
  const file = path.join(dir, 'b.txt');
  fs.writeFileSync(file, 'first\n');
  runHook(dir, file);
  fs.writeFileSync(file, 'changed once\n');
  runHook(dir, file);
  const { snapshotFileFor } = require(hookPath);
  assert.equal(JSON.parse(fs.readFileSync(snapshotFileFor(file), 'utf8')).base, 'first\n');
});

test('a file that does not exist yet has an empty baseline and is marked created', () => {
  const dir = setup();
  const file = path.join(dir, 'new.txt');
  runHook(dir, file);
  const { snapshotFileFor } = require(hookPath);
  const snap = JSON.parse(fs.readFileSync(snapshotFileFor(file), 'utf8'));
  assert.equal(snap.base, '');
  assert.equal(snap.created, true);
});

test('binary and large files are skipped', () => {
  const dir = setup();
  const bin = path.join(dir, 'bin.dat');
  fs.writeFileSync(bin, Buffer.from([0, 1, 2]));
  const big = path.join(dir, 'big.txt');
  fs.writeFileSync(big, 'x'.repeat(1024 * 1024 + 1));
  runHook(dir, bin);
  runHook(dir, big);
  const { snapshotFileFor } = require(hookPath);
  assert.equal(fs.existsSync(snapshotFileFor(bin)), false);
  assert.equal(fs.existsSync(snapshotFileFor(big)), false);
});

test('a bad input never fails the hook', () => {
  setup();
  execFileSync(process.execPath, [hookPath], { input: 'not json', env: process.env });
  execFileSync(process.execPath, [hookPath], { input: '{}', env: process.env });
});
