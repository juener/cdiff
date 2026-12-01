import * as vscode from 'vscode';
import { Tracker } from './tracker';

/** Explorer panel: one row per file that has pending changes. Elements are file keys (vscode.Uri strings). */
export class ChangesTree implements vscode.TreeDataProvider<string>, vscode.Disposable {
  static readonly viewId = 'cdiff.changes';

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<string>;

  constructor(private readonly tracker: Tracker) {
    this.view = vscode.window.createTreeView(ChangesTree.viewId, {
      treeDataProvider: this,
      showCollapseAll: false,
    });
    this.refresh();
  }

  dispose(): void {
    this.view.dispose();
    this.changed.dispose();
  }

  refresh(): void {
    const files = this.tracker.pendingFiles();
    const total = files.reduce((sum, file) => sum + file.count, 0);
    this.view.badge =
      total > 0 ? { value: total, tooltip: `${total} pending change(s) in ${files.length} file(s)` } : undefined;
    this.view.message = files.length > 0 ? `${files.length} file(s), ${total} pending` : undefined;
    this.changed.fire();
  }

  getChildren(element?: string): string[] {
    return element === undefined ? this.tracker.pendingFiles().map((file) => file.key) : [];
  }

  getTreeItem(key: string): vscode.TreeItem {
    const count = this.tracker.getHunks(key).length;
    const uri = vscode.Uri.parse(key);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    item.description = `${count} pending`;
    item.tooltip = vscode.workspace.asRelativePath(uri);
    item.command = { command: 'cdiff.openChanges', title: 'Open first change', arguments: [key] };
    item.contextValue = 'cdiff.file';
    return item;
  }
}
