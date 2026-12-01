import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CdiffApi } from '../../extension';
import { execFileSync } from 'child_process';

/**
 * Takes the pictures for the Marketplace and README. Runs only when CDIFF_SCREENSHOTS_DIR is set
 * (see `npm run screenshots`). The scene is a small TypeScript file that Claude Code "edits",
 * the same way the hook and the file watcher see it in a real session.
 */

const EXTENSION_ID = 'juener.cdiff';

const CART_BEFORE = `export interface CartItem {
  name: string;
  price: number;
  quantity: number;
}

export function totalPrice(items: CartItem[]): number {
  let total = 0;
  for (const item of items) {
    total += item.price;
  }
  return total;
}

export function formatPrice(amount: number): string {
  return \`$\${amount.toFixed(2)}\`;
}
`;

const CART_AFTER = `export interface CartItem {
  name: string;
  price: number;
  quantity: number;
}

export function totalPrice(items: CartItem[]): number {
  let total = 0;
  for (const item of items) {
    total += item.price * item.quantity;
  }
  return total;
}

export function applyDiscount(amount: number, percent: number): number {
  return amount * (1 - percent / 100);
}

export function formatPrice(amount: number): string {
  return \`$\${amount.toFixed(2)}\`;
}
`;

const FORMAT_BEFORE = `export function slugify(title: string): string {
  return title.trim().toLowerCase().replace(/\\s+/g, '-');
}
`;

const FORMAT_AFTER = `export function slugify(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\\s-]/g, '')
    .replace(/\\s+/g, '-');
}
`;

suite('screenshots for the Marketplace listing', () => {
  let api: CdiffApi;
  let root: string;
  let hookPath: string;
  const outDir = process.env.CDIFF_SCREENSHOTS_DIR!;

  const file = (name: string) => path.join(root, name);
  const key = (name: string) => vscode.Uri.file(file(name)).toString();
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(description: string, check: () => boolean, timeoutMs = 8000): Promise<void> {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > timeoutMs) {
        assert.fail(`Timed out waiting for: ${description}`);
      }
      await pause(50);
    }
  }

  /** Runs the real hook script before an edit, as Claude Code does. */
  function runHook(name: string): void {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: root, tool_input: { file_path: file(name) } });
    execFileSync(process.execPath, [hookPath], { input, env: process.env });
  }

  /** Writes a file, as a tool would after the hook has run. */
  function claudeEdits(name: string, content: string): void {
    runHook(name);
    fs.writeFileSync(file(name), content);
  }

  /**
   * Saves the virtual screen cropped to the VS Code window. Without a window manager VS Code opens
   * at 1024x768, centered on the 1440x900 screen that `npm run screenshots` starts (see package.json).
   */
  function capture(name: string): void {
    execFileSync('import', ['-window', 'root', '-crop', '1024x768+208+66', '+repage', path.join(outDir, name)]);
  }

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<CdiffApi>(EXTENSION_ID);
    assert.ok(extension, 'extension is loaded');
    api = await extension.activate();
    root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    hookPath = path.join(extension.extensionPath, 'hooks', 'claude-pre-edit.js');
    fs.mkdirSync(outDir, { recursive: true });

    // A small project with committed files. The leftover file from the test workspace is removed.
    fs.rmSync(file('a.txt'), { force: true });
    fs.mkdirSync(file('src'), { recursive: true });
    fs.writeFileSync(file('src/cart.ts'), CART_BEFORE);
    fs.writeFileSync(file('src/format.ts'), FORMAT_BEFORE);
    execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-q', '-m', 'Add cart and formatting helpers'], { cwd: root, stdio: 'ignore' });
    await pause(400);
  });

  test('the review in the editor, with the pending changes panel', async () => {
    claudeEdits('src/cart.ts', CART_AFTER);
    await waitFor('cart.ts pending', () => api.tracker.getHunks(key('src/cart.ts')).length === 2);
    const doc = await vscode.workspace.openTextDocument(file('src/cart.ts'));
    await vscode.window.showTextDocument(doc);
    // Expanding the panel and refreshing the lenses makes both show up in the capture.
    await vscode.commands.executeCommand('cdiff.changes.focus');
    api.view.refresh();
    await pause(2500);
    capture('01-review.png');
  });

  test('accepting one change keeps the other one pending', async () => {
    const [first] = api.tracker.getHunks(key('src/cart.ts'));
    await vscode.commands.executeCommand('cdiff.acceptHunk', key('src/cart.ts'), first);
    await pause(2500);
    capture('02-accept-one.png');
  });

  test('several files with pending changes', async () => {
    claudeEdits('src/format.ts', FORMAT_AFTER);
    await waitFor('format.ts pending', () => api.tracker.getHunks(key('src/format.ts')).length > 0);
    const doc = await vscode.workspace.openTextDocument(file('src/format.ts'));
    await vscode.window.showTextDocument(doc);
    await pause(2500);
    capture('03-several-files.png');
  });
});
