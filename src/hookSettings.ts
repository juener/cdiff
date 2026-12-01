/**
 * Pure helpers that add and remove cdiff's PreToolUse entry in Claude Code's settings.json.
 * No VS Code or file access here, so the logic can be unit-tested.
 */

/** Matches the hook script's file name. Used to find cdiff's entry again, so it is never added twice. */
export const HOOK_FILE_NAME = 'cdiff-pre-edit.js';

/** The tools whose edits cdiff reviews. */
export const HOOK_MATCHER = 'Edit|Write|MultiEdit';

export interface HookCommand {
  type: 'command';
  command: string;
}

export interface HookEntry {
  matcher?: string;
  hooks?: HookCommand[];
  [key: string]: unknown;
}

export interface ClaudeSettings {
  hooks?: {
    PreToolUse?: HookEntry[];
    [event: string]: unknown;
  };
  [key: string]: unknown;
}

/** The command Claude Code runs. The path is quoted so folders with spaces work. */
export function hookCommandFor(scriptPath: string): string {
  return `node "${scriptPath}"`;
}

function isCdiffCommand(command: unknown): boolean {
  return typeof command === 'string' && command.includes(HOOK_FILE_NAME);
}

function isCdiffEntry(entry: HookEntry): boolean {
  return Array.isArray(entry.hooks) && entry.hooks.some((hook) => isCdiffCommand(hook?.command));
}

/**
 * Returns settings with cdiff's PreToolUse entry set to `command`.
 * An existing cdiff entry is replaced, so running the install again updates the path.
 * Other hooks are left as they are. The input object is not modified.
 */
export function addHook(settings: ClaudeSettings, command: string): ClaudeSettings {
  const next: ClaudeSettings = JSON.parse(JSON.stringify(settings ?? {}));
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const existing = Array.isArray(next.hooks.PreToolUse) ? next.hooks.PreToolUse : [];
  const others = existing.filter((entry) => !isCdiffEntry(entry));
  next.hooks.PreToolUse = [
    ...others,
    { matcher: HOOK_MATCHER, hooks: [{ type: 'command', command }] },
  ];
  return next;
}

/**
 * Returns settings without cdiff's PreToolUse entry. Other hooks are kept.
 * If nothing else remains under `hooks`, the empty keys are removed.
 */
export function removeHook(settings: ClaudeSettings): ClaudeSettings {
  const next: ClaudeSettings = JSON.parse(JSON.stringify(settings ?? {}));
  if (!next.hooks || typeof next.hooks !== 'object' || !Array.isArray(next.hooks.PreToolUse)) {
    return next;
  }
  next.hooks.PreToolUse = next.hooks.PreToolUse.filter((entry) => !isCdiffEntry(entry));
  if (next.hooks.PreToolUse.length === 0) {
    delete next.hooks.PreToolUse;
  }
  if (Object.keys(next.hooks).length === 0) {
    delete next.hooks;
  }
  return next;
}

/** True when settings already contain cdiff's PreToolUse entry. */
export function hasHook(settings: ClaudeSettings): boolean {
  const entries = settings?.hooks?.PreToolUse;
  return Array.isArray(entries) && entries.some(isCdiffEntry);
}
