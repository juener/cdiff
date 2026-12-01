import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Hunk, acceptHunk, computeHunks, planReplaceLines, revertedLines, splitLines } from './diff';
import { readHead } from './git';
import { BaselineStore, Entry } from './store';
import { Snapshot, deleteSnapshot, listSnapshotFiles, readSnapshot } from './snapshots';

export interface RefreshRequest {
  /** Re-read Git HEAD. Edits in the editor do not need it. */
  needHead: boolean;
  /** The file was just created on disk, so an untracked file starts from empty. */
  created?: boolean;
}

interface Pending extends RefreshRequest {
  timer: NodeJS.Timeout;
}

export type ReviewMode = 'claudeEdits' | 'allChanges';

const DEBOUNCE_MS = 200;

/**
 * Owns the baselines and the pending changes for every file.
 *
 * Mode "claudeEdits" (default): only files that a Claude Code hook took a snapshot of are reviewed. The
 * snapshot is the baseline. A review ends when nothing is pending, and then the snapshot is removed.
 *
 * Mode "allChanges": every file in the workspace is compared with Git HEAD. HEAD moving forward accepts
 * the committed changes.
 *
 * Every pending change is a diff between the baseline and the current text.
 */
export class Tracker implements vscode.Disposable {
  private readonly hunks = new Map<string, Hunk[]>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, Pending>();
  /** Files in a review started by a snapshot (claudeEdits mode). */
  private readonly reviewed = new Set<string>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly trackedChanged = new vscode.EventEmitter<void>();
  /** Fires when the set of reviewed files changes, so file watchers can follow it. */
  readonly onDidChangeTracked = this.trackedChanged.event;

  constructor(
    private readonly store: BaselineStore,
    private readonly log: vscode.OutputChannel,
  ) {}

  dispose(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
    }
    this.changed.dispose();
    this.trackedChanged.dispose();
  }

  reviewMode(): ReviewMode {
    return vscode.workspace.getConfiguration('cdiff').get<ReviewMode>('mode', 'claudeEdits');
  }

  getHunks(key: string): Hunk[] {
    return this.hunks.get(key) ?? [];
  }

  /** Files with at least one pending change, sorted by path. */
  pendingFiles(): { key: string; count: number }[] {
    return [...this.hunks.entries()]
      .filter(([, hunks]) => hunks.length > 0)
      .map(([key, hunks]) => ({ key, count: hunks.length }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Files in a review (claudeEdits mode). Used to add and remove file watchers. */
  reviewedKeys(): string[] {
    return [...this.reviewed];
  }

  getBaseline(key: string): string | undefined {
    return this.store.get(key)?.base;
  }

  /** Enabled, a local file, inside a workspace folder, and not in an ignored folder. */
  private inScope(uri: vscode.Uri): boolean {
    const config = vscode.workspace.getConfiguration('cdiff');
    if (!config.get<boolean>('enabled', true) || uri.scheme !== 'file') {
      return false;
    }
    if (!vscode.workspace.getWorkspaceFolder(uri)) {
      return false;
    }
    const ignored = new Set(config.get<string[]>('ignoredFolders', []));
    const folders = path.dirname(uri.fsPath).split(path.sep);
    return !folders.some((folder) => ignored.has(folder));
  }

  /** Whether the extension should show and refresh this file. */
  isEligible(uri: vscode.Uri): boolean {
    if (!this.inScope(uri)) {
      return false;
    }
    if (this.reviewMode() === 'allChanges') {
      return true;
    }
    // Baselines left over from allChanges mode are dropped on the next refresh, because the file is not in review.
    return this.reviewed.has(uri.toString());
  }

  /** Debounced refresh, so a burst of writes or keystrokes runs once. */
  schedule(uri: vscode.Uri, request: RefreshRequest): void {
    const key = uri.toString();
    const previous = this.pending.get(key);
    if (previous) {
      clearTimeout(previous.timer);
    }
    const merged: RefreshRequest = {
      needHead: request.needHead || (previous?.needHead ?? false),
      created: request.created || (previous?.created ?? false),
    };
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void this.enqueue(key, () => this.refresh(uri, merged));
    }, DEBOUNCE_MS);
    this.pending.set(key, { ...merged, timer });
  }

  /** Check every tracked file again: against HEAD in allChanges mode, from disk otherwise. */
  recheckAll(): void {
    const keys = new Set([...this.store.keys(), ...this.reviewed]);
    for (const key of keys) {
      this.schedule(vscode.Uri.parse(key), { needHead: true });
    }
  }

  /** Load the snapshots that already exist, for example after VS Code restarts. */
  async loadSnapshots(): Promise<void> {
    for (const file of await listSnapshotFiles()) {
      const snapshot = await readSnapshot(file);
      if (snapshot) {
        await this.adoptSnapshot(snapshot);
      }
    }
  }

  /** A hook wrote a snapshot: the file joins the review, with the snapshot's content as its baseline. */
  async adoptSnapshot(snapshot: Snapshot): Promise<void> {
    const uri = vscode.Uri.file(snapshot.path);
    if (this.reviewMode() !== 'claudeEdits' || !this.inScope(uri)) {
      return;
    }
    const key = uri.toString();
    if (!this.store.get(key)) {
      await this.store.set({ key, base: snapshot.base, head: null });
    }
    if (!this.reviewed.has(key)) {
      this.reviewed.add(key);
      this.trackedChanged.fire();
    }
    this.schedule(uri, { needHead: false });
  }

  async forget(key: string): Promise<void> {
    this.hunks.delete(key);
    await this.store.delete(key);
    if (this.reviewed.delete(key)) {
      this.trackedChanged.fire();
    }
    this.changed.fire();
  }

  /** Accept one change: its baseline lines are replaced by the current lines. */
  async acceptHunk(key: string, hunk: Hunk): Promise<boolean> {
    const uri = vscode.Uri.parse(key);
    const result = await this.enqueue(key, async () => {
      const entry = this.store.get(key);
      const text = await this.readCurrent(uri);
      const current = this.findHunk(entry, text, hunk);
      if (!entry || !current || text === undefined) {
        return false;
      }
      await this.store.set({ ...entry, base: acceptHunk(entry.base, text, current) });
      await this.refresh(uri, { needHead: false });
      return true;
    });
    return result ?? false;
  }

  /** Revert one change: the current lines are replaced by the baseline lines, and the file is saved. */
  async revertHunk(key: string, hunk: Hunk): Promise<boolean> {
    const uri = vscode.Uri.parse(key);
    const result = await this.enqueue(key, async () => {
      const entry = this.store.get(key);
      const doc = await vscode.workspace.openTextDocument(uri);
      const text = doc.getText();
      const current = this.findHunk(entry, text, hunk);
      if (!entry || !current) {
        return false;
      }
      const plan = planReplaceLines(
        text,
        current.newIdx,
        current.newIdx + current.newCount,
        revertedLines(entry.base, text, current),
      );
      await this.applyPlan(uri, plan);
      await doc.save(); // same rule as reject all: the file on disk matches the baseline
      return true;
    });
    return result ?? false;
  }

  /** Accept every pending change in the file. */
  async acceptFile(key: string): Promise<void> {
    const uri = vscode.Uri.parse(key);
    await this.enqueue(key, async () => {
      const entry = this.store.get(key);
      const text = await this.readCurrent(uri);
      if (!entry || text === undefined) {
        return;
      }
      await this.store.set({ ...entry, base: text });
      await this.refresh(uri, { needHead: false });
    });
  }

  /** Reject every pending change in the file: the editor text becomes the baseline and is saved. */
  async revertFile(key: string): Promise<void> {
    const uri = vscode.Uri.parse(key);
    await this.enqueue(key, async () => {
      const entry = this.store.get(key);
      if (!entry) {
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      const text = doc.getText();
      const plan = planReplaceLines(text, 0, splitLines(text).length, splitLines(entry.base));
      await this.applyPlan(uri, plan);
      await doc.save(); // reject means the file on disk goes back to the baseline too
    });
  }

  /** Text the user is looking at: the open document if it has unsaved edits, otherwise the file on disk. */
  private async readCurrent(uri: vscode.Uri): Promise<string | undefined> {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (doc?.isDirty) {
      return doc.getText();
    }
    return this.readDisk(uri);
  }

  private async readDisk(uri: vscode.Uri): Promise<string | undefined> {
    const maxBytes = vscode.workspace.getConfiguration('cdiff').get<number>('maxFileSizeKB', 1024) * 1024;
    try {
      const stat = await fs.stat(uri.fsPath);
      if (stat.size > maxBytes) {
        return undefined;
      }
      const buffer = await fs.readFile(uri.fsPath);
      if (buffer.includes(0)) {
        return undefined; // binary
      }
      return buffer.toString('utf8');
    } catch {
      return undefined;
    }
  }

  private findHunk(entry: Entry | undefined, text: string | undefined, hunk: Hunk): Hunk | undefined {
    if (!entry || text === undefined) {
      return undefined;
    }
    return computeHunks(entry.base, text).find(
      (candidate) =>
        candidate.newIdx === hunk.newIdx &&
        candidate.newCount === hunk.newCount &&
        candidate.oldIdx === hunk.oldIdx &&
        candidate.oldCount === hunk.oldCount,
    );
  }

  private async applyPlan(uri: vscode.Uri, plan: ReturnType<typeof planReplaceLines>): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(plan.startLine, plan.startChar, plan.endLine, plan.endChar),
      plan.newText,
    );
    await vscode.workspace.applyEdit(edit);
  }

  /** Runs tasks for one file one after another. A failed task is logged and does not block the next. */
  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T | undefined> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.then(task).catch((error: unknown) => {
      this.log.appendLine(`[${key}] ${String(error)}`);
      return undefined;
    });
    this.queues.set(key, run.then(() => undefined));
    return run;
  }

  /**
   * The review of a file is over: nothing is pending anymore. Its baseline and its snapshot are removed, so the
   * next edit by Claude starts a new review from the content at that time.
   */
  private async finishReview(key: string, absPath: string): Promise<void> {
    this.hunks.delete(key);
    this.reviewed.delete(key);
    await this.store.delete(key);
    await deleteSnapshot(absPath);
    this.trackedChanged.fire();
    this.changed.fire();
  }

  private async refresh(uri: vscode.Uri, request: RefreshRequest): Promise<void> {
    const key = uri.toString();
    const claude = this.reviewMode() === 'claudeEdits';
    if (!this.isEligible(uri)) {
      if (this.store.get(key) || this.hunks.has(key)) {
        await this.forget(key);
      }
      return;
    }
    const text = await this.readCurrent(uri);
    if (text === undefined) {
      if (this.store.get(key)) {
        await this.forget(key);
      }
      return;
    }

    const existing = this.store.get(key);
    const before = this.hunks.get(key)?.length ?? 0;
    const head = !claude && (request.needHead || !existing) ? await readHead(uri.fsPath) : undefined;

    let entry: Entry;
    if (!existing) {
      if (head?.kind === 'ok') {
        entry = { key, base: head.text, head: head.text };
      } else if (head?.kind === 'untracked' && request.created) {
        entry = { key, base: '', head: null }; // a new file: everything in it is a change
      } else {
        entry = { key, base: text, head: null }; // nothing to compare with yet
      }
    } else if (head?.kind === 'ok' && head.text !== existing.head) {
      entry = { key, base: head.text, head: head.text }; // HEAD moved: committed changes are accepted
    } else {
      entry = existing;
    }

    const hunks = computeHunks(entry.base, text);
    if (claude && hunks.length === 0 && before > 0) {
      await this.finishReview(key, uri.fsPath);
      return;
    }
    // A file with no pending changes and no stored baseline needs no storage: HEAD is its baseline.
    if (existing ? entry !== existing : hunks.length > 0) {
      await this.store.set(entry);
    }
    this.hunks.set(key, hunks);
    this.changed.fire();
  }
}
