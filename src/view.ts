import * as vscode from 'vscode';
import { Hunk, splitLines } from './diff';
import { Tracker } from './tracker';

/**
 * Editor side of the review: decorations, CodeLens controls at the top of a file,
 * the status bar, and navigation between changes (inside a file, then across files).
 */
export class View implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly added = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
    overviewRulerColor: new vscode.ThemeColor('diffEditor.insertedTextBackground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });

  private readonly removed = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderWidth: '2px 0 0 0',
    borderColor: new vscode.ThemeColor('editorError.foreground'),
    overviewRulerColor: new vscode.ThemeColor('editorError.foreground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });

  // The deleted text itself, shown in red on the line where the change starts. Its full text is in the hover.
  private readonly removedText = vscode.window.createTextEditorDecorationType({
    before: {
      color: new vscode.ThemeColor('editorError.foreground'),
      backgroundColor: new vscode.ThemeColor('diffEditor.removedLineBackground'),
      margin: '0 1.5em 0 0',
      textDecoration: 'line-through',
    },
  });

  private readonly lensChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensChanged.event;
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

  // Fixed file actions in the status bar. They stay visible when the top of the file has scrolled away.
  private readonly fileActions = {
    previous: this.statusItem('$(arrow-up)', 'Previous change (crosses files)', 'cdiff.previousChange', 104),
    next: this.statusItem('$(arrow-down)', 'Next change (crosses files)', 'cdiff.nextChange', 103),
    accept: this.statusItem('$(check)', 'Accept all changes in this file', 'cdiff.acceptFile', 102),
    reject: this.statusItem('$(discard)', 'Reject all changes in this file (restores and saves it)', 'cdiff.revertFile', 101),
  };

  constructor(private readonly tracker: Tracker) {}

  dispose(): void {
    this.added.dispose();
    this.removed.dispose();
    this.removedText.dispose();
    this.lensChanged.dispose();
    this.status.dispose();
    for (const item of Object.values(this.fileActions)) {
      item.dispose();
    }
  }

  private statusItem(text: string, tooltip: string, command: string, priority: number): vscode.StatusBarItem {
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
    item.text = text;
    item.tooltip = tooltip;
    item.command = command;
    return item;
  }

  /** Show the file actions in the status bar only while the active file has pending changes. */
  private updateFileActions(activeKey: string | undefined): void {
    const count = this.enabled() && activeKey !== undefined ? this.tracker.getHunks(activeKey).length : 0;
    if (count === 0) {
      for (const item of Object.values(this.fileActions)) {
        item.hide();
      }
      return;
    }
    this.fileActions.accept.text = `$(check) Accept all (${count})`;
    this.fileActions.reject.text = '$(discard) Reject all';
    for (const item of Object.values(this.fileActions)) {
      item.show();
    }
  }

  enabled(): boolean {
    return vscode.workspace.getConfiguration('cdiff').get<boolean>('enabled', true);
  }

  /** Repaint every visible editor, the CodeLenses, the status bar and the menu conditions. */
  refresh(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.paint(editor);
    }
    this.lensChanged.fire();
    this.updateStatus();
  }

  paint(editor: vscode.TextEditor): void {
    if (!this.enabled() || !this.tracker.isEligible(editor.document.uri)) {
      editor.setDecorations(this.added, []);
      editor.setDecorations(this.removed, []);
      editor.setDecorations(this.removedText, []);
      return;
    }
    const key = editor.document.uri.toString();
    const baseLines = splitLines(this.tracker.getBaseline(key) ?? '');
    const lastLine = editor.document.lineCount - 1;
    const added: vscode.DecorationOptions[] = [];
    const removed: vscode.DecorationOptions[] = [];
    const removedText: vscode.DecorationOptions[] = [];

    for (const hunk of this.tracker.getHunks(key)) {
      const deleted = hunk.oldCount > 0 ? baseLines.slice(hunk.oldIdx, hunk.oldIdx + hunk.oldCount) : [];
      const hover = deleted.length > 0 ? removedHover(deleted) : undefined;
      if (hunk.newCount > 0) {
        const start = Math.min(hunk.newIdx, lastLine);
        const end = Math.min(hunk.newIdx + hunk.newCount - 1, lastLine);
        added.push({ range: new vscode.Range(start, 0, end, 0), hoverMessage: hover });
      } else {
        const line = Math.min(hunk.newIdx, lastLine);
        removed.push({ range: new vscode.Range(line, 0, line, 0), hoverMessage: hover });
      }
      if (deleted.length > 0) {
        removedText.push(deletedLabel(deleted, hunk, lastLine, hover));
      }
    }
    editor.setDecorations(this.added, added);
    editor.setDecorations(this.removed, removed);
    editor.setDecorations(this.removedText, removedText);
  }

  /**
   * Per change: Accept / Revert above the changed lines.
   * Per file: a bar on the first line with Previous, Next, Accept all and Reject all for the whole file.
   */
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.enabled() || !this.tracker.isEligible(document.uri)) {
      return [];
    }
    const key = document.uri.toString();
    const hunks = this.tracker.getHunks(key);
    if (hunks.length === 0) {
      return [];
    }
    const lenses: vscode.CodeLens[] = [];
    const top = new vscode.Range(0, 0, 0, 0);
    lenses.push(
      new vscode.CodeLens(top, { title: '$(arrow-up) Previous', tooltip: 'Previous change (crosses files)', command: 'cdiff.previousChange' }),
      new vscode.CodeLens(top, { title: '$(arrow-down) Next', tooltip: 'Next change (crosses files)', command: 'cdiff.nextChange' }),
      new vscode.CodeLens(top, {
        title: `$(check) Accept all in file (${hunks.length})`,
        tooltip: 'Keep every change in this file. Does not move the cursor.',
        command: 'cdiff.acceptFile',
        arguments: [key],
      }),
      new vscode.CodeLens(top, {
        title: '$(discard) Reject all in file',
        tooltip: 'Restore this file to its baseline and save it',
        command: 'cdiff.revertFile',
        arguments: [key],
      }),
    );

    for (const hunk of hunks) {
      const line = Math.min(hunk.newIdx, document.lineCount - 1);
      const range = new vscode.Range(line, 0, line, 0);
      lenses.push(
        new vscode.CodeLens(range, {
          title: '$(check) Accept',
          tooltip: 'Keep this change as reviewed',
          command: 'cdiff.acceptHunk',
          arguments: [key, hunk],
        }),
        new vscode.CodeLens(range, {
          title: '$(discard) Revert',
          tooltip: 'Put back the original lines in the editor (save the file to write it to disk)',
          command: 'cdiff.revertHunk',
          arguments: [key, hunk],
        }),
      );
    }
    return lenses;
  }

  /** Status bar totals over the workspace, and the context keys that show the editor title buttons. */
  updateStatus(): void {
    const files = this.tracker.pendingFiles();
    const total = files.reduce((sum, file) => sum + file.count, 0);
    const activeKey = vscode.window.activeTextEditor?.document.uri.toString();
    const activeHasPending = activeKey !== undefined && this.tracker.getHunks(activeKey).length > 0;

    void vscode.commands.executeCommand('setContext', 'cdiff.anyPending', this.enabled() && total > 0);
    void vscode.commands.executeCommand('setContext', 'cdiff.activeHasPending', this.enabled() && activeHasPending);

    this.updateFileActions(activeKey);
    if (files.length === 0 || !this.enabled()) {
      this.status.hide();
      return;
    }
    this.status.text = `$(git-compare) ${files.length} file(s), ${total} pending`;
    this.status.command = 'cdiff.changes.focus';
    this.status.tooltip = 'cdiff: open the list of pending changes';
    this.status.show();
  }

  /**
   * Call after a file's changes were accepted or rejected. If the file is now clean, go to the first change
   * of the next file (by path, wrapping around) that still has pending changes.
   */
  async advanceAfter(key: string): Promise<void> {
    if (this.tracker.getHunks(key).length > 0) {
      return;
    }
    const others = this.tracker
      .pendingFiles()
      .map((file) => file.key)
      .filter((other) => other !== key)
      .sort((a, b) => a.localeCompare(b));
    if (others.length === 0) {
      void vscode.window.setStatusBarMessage('cdiff: all changes reviewed', 4000);
      return;
    }
    const next = others.find((other) => other.localeCompare(key) > 0) ?? others[0];
    await this.openChange(next, 'first');
  }

  /** Open a file and put the cursor on its first (or last) pending change. */
  async openChange(key: string, which: 'first' | 'last'): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(key));
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const sorted = [...this.tracker.getHunks(key)].sort((a, b) => a.newIdx - b.newIdx);
    const target = which === 'first' ? sorted[0] : sorted[sorted.length - 1];
    if (target) {
      this.reveal(editor, target.newIdx);
    }
  }

  /**
   * Next (direction 1) or previous (-1) change. Stays in the current file while it has changes
   * in that direction, then moves to the first (or last) change of the next (or previous) file that has pending changes.
   */
  async navigate(direction: 1 | -1): Promise<void> {
    const files = this.tracker.pendingFiles().map((file) => file.key);
    if (files.length === 0) {
      void vscode.window.setStatusBarMessage('cdiff: no pending changes', 3000);
      return;
    }
    const editor = vscode.window.activeTextEditor;
    const currentKey = editor?.document.uri.toString();
    if (editor && currentKey !== undefined && this.tracker.getHunks(currentKey).length > 0) {
      const sorted = [...this.tracker.getHunks(currentKey)].sort((a, b) => a.newIdx - b.newIdx);
      const line = editor.selection.active.line;
      const inFile =
        direction === 1 ? sorted.find((hunk) => hunk.newIdx > line) : [...sorted].reverse().find((hunk) => hunk.newIdx < line);
      if (inFile) {
        this.reveal(editor, inFile.newIdx);
        return;
      }
    }

    const index = currentKey === undefined ? -1 : files.indexOf(currentKey);
    if (direction === 1) {
      const next = files[(index + 1) % files.length];
      await this.openChange(next, 'first');
    } else {
      const previous = files[(index - 1 + files.length) % files.length];
      await this.openChange(previous, 'last');
    }
  }

  private reveal(editor: vscode.TextEditor, line: number): void {
    const lineNo = Math.min(line, editor.document.lineCount - 1);
    const position = new vscode.Position(lineNo, 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }
}

/** Longest deleted text shown inline. The hover shows the rest. */
const MAX_LABEL_LENGTH = 160;

/**
 * The deleted lines as one red label, placed before the first line of the change (or after the last line
 * when the change deletes the end of the file). Lines are joined with a return sign, trimmed, and cut short.
 */
function deletedLabel(
  deleted: string[],
  hunk: Hunk,
  lastLine: number,
  hover: vscode.MarkdownString | undefined,
): vscode.DecorationOptions {
  const text = deleted.map((line) => line.trim()).filter((line) => line.length > 0).join('  \u21b5  ');
  const contentText = text.length > MAX_LABEL_LENGTH ? text.slice(0, MAX_LABEL_LENGTH - 1) + '\u2026' : text;
  const atEnd = hunk.newIdx > lastLine;
  const line = atEnd ? lastLine : Math.min(hunk.newIdx, lastLine);
  const position = new vscode.Range(line, 0, line, 0);
  return {
    range: position,
    hoverMessage: hover,
    renderOptions: atEnd ? { after: { contentText } } : { before: { contentText } },
  };
}

function removedHover(lines: string[]): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  markdown.appendText('Removed by this change:');
  markdown.appendCodeblock(lines.join('\n'), 'text');
  return markdown;
}
