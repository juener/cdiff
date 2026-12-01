import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Written by hooks/claude-pre-edit.js before a file's first edit in a review. */
export interface Snapshot {
  /** Absolute path of the file. */
  path: string;
  /** Content before the first edit. */
  base: string;
  /** The file did not exist before Claude created it. */
  created: boolean;
  takenAt: string;
}

/** Folder for snapshots. CDIFF_DIR overrides the default, for tests. Must match hooks/claude-pre-edit.js. */
export function snapshotDirectory(): string {
  const root = process.env.CDIFF_DIR || path.join(os.homedir(), '.cache', 'cdiff');
  return path.join(root, 'snapshots');
}

export function snapshotFileFor(absPath: string): string {
  return path.join(snapshotDirectory(), createHash('sha1').update(absPath).digest('hex') + '.json');
}

export async function readSnapshot(file: string): Promise<Snapshot | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as Snapshot;
  } catch {
    return undefined;
  }
}

export async function listSnapshotFiles(): Promise<string[]> {
  const dir = snapshotDirectory();
  try {
    const names = await fs.readdir(dir);
    return names.filter((name) => name.endsWith('.json')).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

export async function deleteSnapshot(absPath: string): Promise<void> {
  await fs.rm(snapshotFileFor(absPath), { force: true });
}
