import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { addHook, ClaudeSettings, hasHook, HOOK_FILE_NAME, hookCommandFor, removeHook } from './hookSettings';

/**
 * Installs and removes the Claude Code hook from the "cdiff: ..." commands.
 * The script is copied to ~/.claude/hooks, so the path in settings.json does not change
 * when the extension updates. Nothing is written until the user confirms.
 */

function claudeDirectory(): string {
  return path.join(os.homedir(), '.claude');
}

function settingsPath(): string {
  return path.join(claudeDirectory(), 'settings.json');
}

function installedScriptPath(): string {
  return path.join(claudeDirectory(), 'hooks', HOOK_FILE_NAME);
}

async function readSettings(file: string): Promise<ClaudeSettings> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  if (raw.trim() === '') {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('settings.json does not contain a JSON object');
  }
  return parsed as ClaudeSettings;
}

/** Checks that `node` runs, because Claude Code runs the hook with it. */
function nodeAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('node', ['--version'], (error) => resolve(!error));
  });
}

export async function installHook(context: vscode.ExtensionContext): Promise<void> {
  // The script ships as hooks/claude-pre-edit.js and is installed under the name cdiff looks for.
  const source = path.join(context.extensionPath, 'hooks', 'claude-pre-edit.js');
  const target = installedScriptPath();
  const settingsFile = settingsPath();

  let current: ClaudeSettings;
  try {
    current = await readSettings(settingsFile);
  } catch (error) {
    void vscode.window.showErrorMessage(
      `cdiff: could not read ${settingsFile} (${String(error)}). Fix the file, then try again. Nothing was changed.`,
    );
    return;
  }

  const next = addHook(current, hookCommandFor(target));
  const alreadyInstalled = hasHook(current);
  const action = alreadyInstalled ? 'Update the cdiff hook' : 'Install the cdiff hook';
  const choice = await vscode.window.showWarningMessage(
    `${action} for Claude Code?\n\n` +
      `This copies the hook script to ${target} and adds one PreToolUse entry to ${settingsFile}. ` +
      `A backup of settings.json is kept next to it. Your other settings and hooks are not changed.`,
    { modal: true },
    action,
  );
  if (choice !== action) {
    return;
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);

  try {
    await fs.access(settingsFile);
    await fs.copyFile(settingsFile, settingsFile + '.cdiff-backup');
  } catch {
    // No settings.json yet, so there is nothing to back up.
  }
  await fs.mkdir(claudeDirectory(), { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify(next, null, 2) + '\n', 'utf8');

  const hasNode = await nodeAvailable();
  const message = hasNode
    ? 'cdiff: the Claude Code hook is installed. Restart Claude Code if it is already running.'
    : 'cdiff: the hook is installed, but `node` was not found on the PATH. Claude Code needs Node.js to run the hook.';
  void vscode.window.showInformationMessage(message);
}

export async function removeHookCommand(): Promise<void> {
  const settingsFile = settingsPath();
  let current: ClaudeSettings;
  try {
    current = await readSettings(settingsFile);
  } catch (error) {
    void vscode.window.showErrorMessage(`cdiff: could not read ${settingsFile} (${String(error)}). Nothing was changed.`);
    return;
  }
  if (!hasHook(current)) {
    void vscode.window.showInformationMessage('cdiff: the Claude Code hook is not installed.');
    return;
  }

  const action = 'Remove the cdiff hook';
  const choice = await vscode.window.showWarningMessage(
    `Remove the cdiff hook from ${settingsFile}? Your other settings and hooks are kept, and a backup is written next to the file.`,
    { modal: true },
    action,
  );
  if (choice !== action) {
    return;
  }

  await fs.copyFile(settingsFile, settingsFile + '.cdiff-backup');
  await fs.writeFile(settingsFile, JSON.stringify(removeHook(current), null, 2) + '\n', 'utf8');
  await fs.rm(installedScriptPath(), { force: true });
  void vscode.window.showInformationMessage('cdiff: the Claude Code hook was removed.');
}
