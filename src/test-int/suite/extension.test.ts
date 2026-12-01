import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CdiffApi } from '../../extension';
import { snapshotFileFor } from '../../snapshots';
import { execFileSync } from 'child_process';

const EXTENSION_ID = 'juener.cdiff';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

async function waitFor(description: string, check: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      assert.fail(`Timed out waiting for: ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

suite('cdiff in VS Code', () => {
  let api: CdiffApi;
  let root: string;
  let hookPath: string;

  async function setMode(mode: 'claudeEdits' | 'allChanges'): Promise<void> {
    await vscode.workspace.getConfiguration('cdiff').update('mode', mode, vscode.ConfigurationTarget.Workspace);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  /** Runs the real hook script, as Claude Code does before an edit. */
  function runHook(filePath: string): void {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: root, tool_input: { file_path: filePath } });
    execFileSync(process.execPath, [hookPath], { input, env: process.env });
  }

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<CdiffApi>(EXTENSION_ID);
    assert.ok(extension, 'extension is loaded');
    api = await extension.activate();
    root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    hookPath = path.join(extension.extensionPath, 'hooks', 'claude-pre-edit.js');
    await setMode('allChanges');
  });

  const file = (name: string) => path.join(root, name);
  const key = (name: string) => vscode.Uri.file(file(name)).toString();

  test('a change made on disk (like Claude Code) shows as pending against HEAD', async () => {
    // HEAD is 'one\ntwo\nthree\nfour\n'. Claude changes 'two' and appends 'five'.
    fs.writeFileSync(file('a.txt'), 'one\nTWO\nthree\nfour\nfive\n');
    await waitFor('pending change for a.txt', () => api.tracker.getHunks(key('a.txt')).length > 0);
    assert.deepStrictEqual(api.tracker.getHunks(key('a.txt')), [
      { newIdx: 1, newCount: 1, oldIdx: 1, oldCount: 1 },
      { newIdx: 4, newCount: 1, oldIdx: 4, oldCount: 0 },
    ]);
  });

  test('accepting one change keeps the other pending', async () => {
    const [first] = api.tracker.getHunks(key('a.txt'));
    const accepted = await api.tracker.acceptHunk(key('a.txt'), first);
    assert.strictEqual(accepted, true);
    const left = api.tracker.getHunks(key('a.txt'));
    assert.strictEqual(left.length, 1);
    assert.strictEqual(left[0].newIdx, 4);
  });

  test('accepting the rest clears the file', async () => {
    await api.tracker.acceptFile(key('a.txt'));
    assert.deepStrictEqual(api.tracker.getHunks(key('a.txt')), []);
  });

  test('reverting a change edits the open document back to the baseline', async () => {
    // The baseline is now 'one\nTWO\nthree\nfour\nfive\n' (the earlier tests accepted those changes).
    fs.writeFileSync(file('a.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\n');
    await waitFor('pending change', () => api.tracker.getHunks(key('a.txt')).length > 0);
    const doc = await vscode.workspace.openTextDocument(file('a.txt'));
    const [hunk] = api.tracker.getHunks(key('a.txt'));
    assert.strictEqual(await api.tracker.revertHunk(key('a.txt'), hunk), true);
    await waitFor('revert applied', () => doc.getText() === 'one\nTWO\nthree\nfour\nfive\n');
    await doc.save();
    await waitFor('no pending change', () => api.tracker.getHunks(key('a.txt')).length === 0);
  });

  test('revert all changes in a file restores the baseline text', async () => {
    fs.writeFileSync(file('a.txt'), 'x\none\nthree\nfour\nfive\n');
    await waitFor('pending change', () => api.tracker.getHunks(key('a.txt')).length > 0);
    const doc = await vscode.workspace.openTextDocument(file('a.txt'));
    await api.tracker.revertFile(key('a.txt'));
    await waitFor('file restored', () => doc.getText() === 'one\nTWO\nthree\nfour\nfive\n');
    await doc.save();
    await waitFor('no pending change', () => api.tracker.getHunks(key('a.txt')).length === 0);
  });

  test('a new file is one big change until it is accepted', async () => {
    fs.writeFileSync(file('new.txt'), 'hello\nworld\n');
    await waitFor('new file pending', () => api.tracker.getHunks(key('new.txt')).length > 0);
    assert.strictEqual(api.tracker.getHunks(key('new.txt'))[0].oldCount, 0);
    await api.tracker.acceptFile(key('new.txt'));
    assert.deepStrictEqual(api.tracker.getHunks(key('new.txt')), []);
  });

  test('a commit accepts the changes it contains', async () => {
    fs.writeFileSync(file('a.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\n');
    await waitFor('pending change', () => api.tracker.getHunks(key('a.txt')).length > 0);
    git(root, 'add', 'a.txt');
    git(root, 'commit', '-q', '-m', 'change');
    api.tracker.recheckAll();
    await waitFor('commit accepted', () => api.tracker.getHunks(key('a.txt')).length === 0);
  });

  test('a file outside the ignored folders that is deleted is forgotten', async () => {
    fs.rmSync(file('new.txt'));
    await waitFor('forgotten', () => api.tracker.getBaseline(key('new.txt')) === undefined);
  });

  test('accept all in a file moves to the next file with changes, on its first change', async () => {
    fs.writeFileSync(file('nav1.txt'), 'a\nb\n');
    fs.writeFileSync(file('nav2.txt'), 'x\ny\n');
    await waitFor('nav1 pending', () => api.tracker.getHunks(key('nav1.txt')).length > 0);
    await waitFor('nav2 pending', () => api.tracker.getHunks(key('nav2.txt')).length > 0);

    const doc1 = await vscode.workspace.openTextDocument(file('nav1.txt'));
    await vscode.window.showTextDocument(doc1);
    // The editor title button passes the file URI, not a key string.
    await vscode.commands.executeCommand('cdiff.acceptFile', doc1.uri);
    await waitFor('moved to nav2', () => vscode.window.activeTextEditor?.document.uri.fsPath === file('nav2.txt'));
    assert.strictEqual(vscode.window.activeTextEditor?.selection.active.line, 0);
    assert.deepStrictEqual(api.tracker.getHunks(key('nav1.txt')), []);
    await api.tracker.acceptFile(key('nav2.txt'));
  });

  test('accepting the last change of a file moves to the next file with changes', async () => {
    fs.writeFileSync(file('nav3.txt'), 'p\nq\n');
    fs.writeFileSync(file('nav4.txt'), 'r\n');
    await waitFor('nav3 pending', () => api.tracker.getHunks(key('nav3.txt')).length > 0);
    await waitFor('nav4 pending', () => api.tracker.getHunks(key('nav4.txt')).length > 0);
    const doc3 = await vscode.workspace.openTextDocument(file('nav3.txt'));
    await vscode.window.showTextDocument(doc3);

    const [hunk] = api.tracker.getHunks(key('nav3.txt'));
    await vscode.commands.executeCommand('cdiff.acceptHunk', key('nav3.txt'), hunk);
    await waitFor('moved to nav4', () => vscode.window.activeTextEditor?.document.uri.fsPath === file('nav4.txt'));
    await api.tracker.acceptFile(key('nav4.txt'));
  });

  test('CodeLens offers the file bar and per-change actions', async () => {
    fs.writeFileSync(file('lens.txt'), 'p\nq\n');
    await waitFor('lens.txt pending', () => api.tracker.getHunks(key('lens.txt')).length > 0);
    const doc = await vscode.workspace.openTextDocument(file('lens.txt'));
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    const titles = (lenses ?? []).map((lens) => lens.command?.title ?? '');
    assert.ok(titles.some((title) => title.includes('Accept all in file')), `titles: ${JSON.stringify(titles)}`);
    assert.ok(titles.some((title) => title.includes('Reject all in file')), `titles: ${JSON.stringify(titles)}`);
    assert.ok(titles.some((title) => title.includes('Accept')), `titles: ${JSON.stringify(titles)}`);
    await api.tracker.acceptFile(key('lens.txt'));
  });

  test('claudeEdits: only files Claude edited are reviewed, and the review ends when all is accepted', async () => {
    await setMode('claudeEdits');
    const human = file('human.txt');
    fs.writeFileSync(human, 'typed by hand\n');
    await new Promise((resolve) => setTimeout(resolve, 600));
    fs.writeFileSync(human, 'typed by hand, changed\n');
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.deepStrictEqual(api.tracker.getHunks(key('human.txt')), [], 'a hand edit is not reviewed');

    const claude = file('claude.txt');
    fs.writeFileSync(claude, 'alpha\nbeta\n');
    runHook(claude); // before Claude's edit: snapshot = 'alpha\nbeta\n'
    fs.writeFileSync(claude, 'alpha\nBETA\n');
    await waitFor('claude.txt reviewed', () => api.tracker.getHunks(key('claude.txt')).length === 1);
    assert.strictEqual(api.tracker.getBaseline(key('claude.txt')), 'alpha\nbeta\n');

    const [hunk] = api.tracker.getHunks(key('claude.txt'));
    assert.strictEqual(await api.tracker.acceptHunk(key('claude.txt'), hunk), true);
    await waitFor('review finished', () => !fs.existsSync(snapshotFileFor(claude)));
    assert.strictEqual(api.tracker.getBaseline(key('claude.txt')), undefined);

    // The next edit by Claude starts a new review from the content at that time.
    runHook(claude);
    fs.writeFileSync(claude, 'alpha\nBETA\ngamma\n');
    await waitFor('second review', () => api.tracker.getHunks(key('claude.txt')).length === 1);
    assert.strictEqual(api.tracker.getBaseline(key('claude.txt')), 'alpha\nBETA\n');
    await api.tracker.acceptFile(key('claude.txt'));
    await waitFor('second review finished', () => !fs.existsSync(snapshotFileFor(claude)));
    await setMode('allChanges');
  });

  test('install and remove the Claude Code hook, in a temporary home folder', async () => {
    // os.homedir() reads HOME, so the real ~/.claude is never touched. The confirmation dialog is answered by the test.
    const home = fs.mkdtempSync(path.join(process.env.CDIFF_DIR ?? os.tmpdir(), 'home-'));
    const realHome = process.env.HOME;
    const windowApi = vscode.window as unknown as { showWarningMessage: unknown };
    const realWarning = windowApi.showWarningMessage;
    const settingsFile = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }));
    try {
      process.env.HOME = home;
      const answers: string[] = [];
      windowApi.showWarningMessage = async (_message: string, _options: unknown, ...items: string[]) => {
        answers.push(items[0]);
        return items[0];
      };

      await vscode.commands.executeCommand('cdiff.installHook');
      const installed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      assert.equal(installed.model, 'opus', 'other settings are kept');
      assert.deepStrictEqual(installed.hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo done' }] }], 'other hooks are kept');
      const entry = installed.hooks.PreToolUse.find((e: { hooks?: { command: string }[] }) => e.hooks?.some((h) => h.command.includes('cdiff-pre-edit.js')));
      assert.ok(entry, 'cdiff entry added');
      assert.equal(entry.matcher, 'Edit|Write|MultiEdit');
      assert.ok(fs.existsSync(path.join(home, '.claude', 'hooks', 'cdiff-pre-edit.js')), 'script copied to ~/.claude/hooks');
      assert.ok(fs.existsSync(settingsFile + '.cdiff-backup'), 'backup written');

      // Running it again updates in place: still one cdiff entry.
      await vscode.commands.executeCommand('cdiff.installHook');
      const again = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      assert.equal(again.hooks.PreToolUse.length, 1);

      await vscode.commands.executeCommand('cdiff.removeHook');
      const removed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      assert.equal(removed.hooks.PreToolUse, undefined, 'cdiff entry removed');
      assert.deepStrictEqual(removed.hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo done' }] }]);
      assert.ok(!fs.existsSync(path.join(home, '.claude', 'hooks', 'cdiff-pre-edit.js')), 'script removed');
      assert.deepStrictEqual(answers, ['Install the cdiff hook', 'Update the cdiff hook', 'Remove the cdiff hook']);
    } finally {
      windowApi.showWarningMessage = realWarning;
      process.env.HOME = realHome;
    }
  });
});
