import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import * as path from 'path';
import { readSnapshot, snapshotDirectory } from './snapshots';
import { Tracker } from './tracker';

/**
 * File watchers, sized to the review mode.
 *
 * claudeEdits (default): one watcher per file in review, plus one for the snapshot folder. Nothing else
 * in the workspace is watched.
 *
 * allChanges: one watcher for the whole workspace, and one for the Git index (to notice commits).
 */
export class Watchers implements vscode.Disposable {
  private readonly perFile = new Map<string, vscode.FileSystemWatcher>();
  private folder: vscode.FileSystemWatcher | undefined;
  private index: vscode.FileSystemWatcher | undefined;
  private snapshots: vscode.FileSystemWatcher | undefined;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly tracker: Tracker) {
    this.subscriptions.push(
      tracker.onDidChangeTracked(() => this.sync()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('cdiff.mode')) {
          this.sync();
        }
      }),
    );
  }

  async start(): Promise<void> {
    await fs.mkdir(snapshotDirectory(), { recursive: true }).catch(() => undefined);
    this.sync();
  }

  /** Bring the watchers in line with the current mode and the files in review. */
  sync(): void {
    if (this.tracker.reviewMode() === 'allChanges') {
      this.disposeClaudeWatchers();
      this.ensureWorkspaceWatchers();
      return;
    }
    this.disposeWorkspaceWatchers();
    this.ensureSnapshotWatcher();
    this.syncFileWatchers();
  }

  dispose(): void {
    this.disposeClaudeWatchers();
    this.disposeWorkspaceWatchers();
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
  }

  private ensureWorkspaceWatchers(): void {
    if (this.folder) {
      return;
    }
    this.folder = vscode.workspace.createFileSystemWatcher('**/*');
    this.folder.onDidCreate((uri) => this.tracker.schedule(uri, { needHead: true, created: true }));
    this.folder.onDidChange((uri) => this.tracker.schedule(uri, { needHead: true }));
    this.folder.onDidDelete((uri) => void this.tracker.forget(uri.toString()));
    this.index = vscode.workspace.createFileSystemWatcher('**/.git/index');
    const recheck = () => this.tracker.recheckAll();
    this.index.onDidCreate(recheck);
    this.index.onDidChange(recheck);
  }

  private disposeWorkspaceWatchers(): void {
    this.folder?.dispose();
    this.index?.dispose();
    this.folder = undefined;
    this.index = undefined;
  }

  private ensureSnapshotWatcher(): void {
    if (this.snapshots) {
      return;
    }
    const dir = snapshotDirectory();
    this.snapshots = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '*.json'));
    const adopt = async (uri: vscode.Uri) => {
      const snapshot = await readSnapshot(uri.fsPath);
      if (snapshot) {
        await this.tracker.adoptSnapshot(snapshot);
      }
    };
    this.snapshots.onDidCreate(adopt);
    this.snapshots.onDidChange(adopt);
  }

  private syncFileWatchers(): void {
    const wanted = new Set(this.tracker.reviewedKeys());
    for (const [key, watcher] of this.perFile) {
      if (!wanted.has(key)) {
        watcher.dispose();
        this.perFile.delete(key);
      }
    }
    for (const key of wanted) {
      if (this.perFile.has(key)) {
        continue;
      }
      const uri = vscode.Uri.parse(key);
      const pattern = new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), path.basename(uri.fsPath));
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(() => this.tracker.schedule(uri, { needHead: false }));
      watcher.onDidCreate(() => this.tracker.schedule(uri, { needHead: false }));
      watcher.onDidDelete(() => void this.tracker.forget(key));
      this.perFile.set(key, watcher);
    }
  }

  private disposeClaudeWatchers(): void {
    for (const watcher of this.perFile.values()) {
      watcher.dispose();
    }
    this.perFile.clear();
    this.snapshots?.dispose();
    this.snapshots = undefined;
  }
}
