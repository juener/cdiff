import * as vscode from 'vscode';
import { Hunk } from './diff';
import { installHook, removeHookCommand } from './hookInstall';
import { BaselineStore } from './store';
import { ChangesTree } from './changes';
import { Tracker } from './tracker';
import { View } from './view';
import { Watchers } from './watchers';

/** What activate() exposes. Only the integration tests use it. */
export interface CdiffApi {
  tracker: Tracker;
  view: View;
}

export async function activate(context: vscode.ExtensionContext): Promise<CdiffApi> {
  const log = vscode.window.createOutputChannel('cdiff');
  const store = new BaselineStore(context.storageUri ?? context.globalStorageUri);
  const tracker = new Tracker(store, log);
  const view = new View(tracker);
  const changes = new ChangesTree(tracker);
  context.subscriptions.push(log, tracker, view, changes);

  try {
    await store.load();
  } catch (error) {
    log.appendLine(`Could not load stored baselines: ${String(error)}`);
  }

  const activeKey = (): string | undefined => vscode.window.activeTextEditor?.document.uri.toString();
  // Editor title and CodeLens buttons pass a URI or nothing, while the tree passes a key string.
  const keyOf = (target: unknown): string | undefined => (typeof target === 'string' ? target : activeKey());
  const notPending = () => void vscode.window.setStatusBarMessage('cdiff: this change is no longer pending', 4000);

  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, view),
    vscode.commands.registerCommand('cdiff.acceptHunk', async (key: string, hunk: Hunk) => {
      if (!(await tracker.acceptHunk(key, hunk))) {
        notPending();
        return;
      }
      await view.advanceAfter(key);
    }),
    vscode.commands.registerCommand('cdiff.revertHunk', async (key: string, hunk: Hunk) => {
      if (!(await tracker.revertHunk(key, hunk))) {
        notPending();
      }
    }),
    vscode.commands.registerCommand('cdiff.acceptFile', async (target?: unknown) => {
      const key = keyOf(target);
      if (key) {
        await tracker.acceptFile(key);
        await view.advanceAfter(key);
      }
    }),
    vscode.commands.registerCommand('cdiff.revertFile', async (target?: unknown) => {
      const key = keyOf(target);
      if (key) {
        await tracker.revertFile(key);
        await view.advanceAfter(key);
      }
    }),
    vscode.commands.registerCommand('cdiff.openChanges', (key: string) => view.openChange(key, 'first')),
    vscode.commands.registerCommand('cdiff.acceptAll', async () => {
      const files = tracker.pendingFiles();
      for (const file of files) {
        await tracker.acceptFile(file.key);
      }
      void vscode.window.setStatusBarMessage(`cdiff: accepted changes in ${files.length} file(s)`, 4000);
    }),
    vscode.commands.registerCommand('cdiff.nextChange', () => view.navigate(1)),
    vscode.commands.registerCommand('cdiff.previousChange', () => view.navigate(-1)),
    vscode.commands.registerCommand('cdiff.refresh', () => tracker.recheckAll()),
    vscode.commands.registerCommand('cdiff.installHook', () => installHook(context)),
    vscode.commands.registerCommand('cdiff.removeHook', () => removeHookCommand()),
  );

  // Disk events come from the watchers, sized to the review mode (see watchers.ts).
  const watchers = new Watchers(tracker);
  await watchers.start();
  await tracker.loadSnapshots();
  context.subscriptions.push(
    watchers,
    vscode.workspace.onDidOpenTextDocument((doc) => tracker.schedule(doc.uri, { needHead: true })),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.scheme === 'file') {
        tracker.schedule(event.document.uri, { needHead: false });
      }
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => view.refresh()),
    vscode.window.onDidChangeActiveTextEditor(() => view.updateStatus()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('cdiff')) {
        tracker.recheckAll();
        view.refresh();
      }
    }),
    tracker.onDidChange(() => {
      view.refresh();
      changes.refresh();
    }),
  );

  for (const doc of vscode.workspace.textDocuments) {
    tracker.schedule(doc.uri, { needHead: true });
  }
  tracker.recheckAll();
  view.refresh();
  return { tracker, view };
}

export function deactivate(): void {
  // Disposables registered in context.subscriptions are cleaned up by VS Code.
}
