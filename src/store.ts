import * as vscode from 'vscode';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

/** The text a file is compared against, plus the Git HEAD it was taken from. */
export interface Entry {
  /** vscode.Uri.toString() of the file. */
  key: string;
  base: string;
  /** Git HEAD content the baseline came from, or null when the file is not in Git. */
  head: string | null;
}

/** Keeps one JSON file per tracked file, in the extension's storage folder. */
export class BaselineStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly dir: vscode.Uri) {}

  async load(): Promise<void> {
    await fs.mkdir(this.dir.fsPath, { recursive: true });
    for (const name of await fs.readdir(this.dir.fsPath)) {
      if (!name.endsWith('.json')) {
        continue;
      }
      try {
        const entry = JSON.parse(await fs.readFile(path.join(this.dir.fsPath, name), 'utf8')) as Entry;
        this.entries.set(entry.key, entry);
      } catch {
        // A damaged file only loses that file's baseline. It is rebuilt on the next refresh.
      }
    }
  }

  get(key: string): Entry | undefined {
    return this.entries.get(key);
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  async set(entry: Entry): Promise<void> {
    this.entries.set(entry.key, entry);
    await fs.writeFile(this.fileFor(entry.key), JSON.stringify(entry), 'utf8');
  }

  async delete(key: string): Promise<void> {
    if (!this.entries.delete(key)) {
      return;
    }
    await fs.rm(this.fileFor(key), { force: true });
  }

  private fileFor(key: string): string {
    const hash = createHash('sha1').update(key).digest('hex');
    return path.join(this.dir.fsPath, `${hash}.json`);
  }
}
