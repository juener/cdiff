#!/usr/bin/env node
// cdiff: Claude Code PreToolUse hook (Edit, Write, MultiEdit).
// Before the first edit of a file in a review, saves the file's current content as the baseline.
// cdiff reads these snapshots, so only files Claude changed are reviewed. Never blocks an edit.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

/** Must match src/snapshots.ts. */
function snapshotDirectory() {
  const root = process.env.CDIFF_DIR || path.join(os.homedir(), '.cache', 'cdiff');
  return path.join(root, 'snapshots');
}

function snapshotFileFor(absPath) {
  return path.join(snapshotDirectory(), crypto.createHash('sha1').update(absPath).digest('hex') + '.json');
}

/** Writes a snapshot for the file in the hook input. Returns true when a new snapshot was written. */
function takeSnapshot(input) {
  const target = input && input.tool_input && input.tool_input.file_path;
  if (typeof target !== 'string' || target === '') {
    return false;
  }
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const absPath = path.resolve(cwd, target);
  const file = snapshotFileFor(absPath);
  if (fs.existsSync(file)) {
    return false; // the review already has a baseline; keep the first one
  }

  let base = '';
  let created = true;
  if (fs.existsSync(absPath)) {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > MAX_BYTES) {
      return false;
    }
    const buffer = fs.readFileSync(absPath);
    if (buffer.includes(0)) {
      return false; // binary
    }
    base = buffer.toString('utf8');
    created = false;
  }

  fs.mkdirSync(snapshotDirectory(), { recursive: true });
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ path: absPath, base, created, takenAt: new Date().toISOString() }));
  fs.renameSync(temp, file);
  return true;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => (raw += chunk));
  process.stdin.on('end', () => {
    try {
      takeSnapshot(JSON.parse(raw));
    } catch {
      // Never block the edit because the snapshot failed.
    }
    process.exit(0);
  });
}

if (require.main === module) {
  main();
}

module.exports = { takeSnapshot, snapshotFileFor, snapshotDirectory };
