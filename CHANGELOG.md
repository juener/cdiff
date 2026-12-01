# Changelog

## 0.1.0

First public release.

- Inline review of changes Claude Code makes: changed lines in green, removed lines marked in red.
- Accept or revert each change, or all changes in a file, from the CodeLens above it, the editor title bar, or the keyboard.
- Next and previous change, across files.
- "cdiff: Pending changes" panel in the Explorer, with the status bar totals.
- `claudeEdits` mode (default): reviews only the files Claude Code edited, using a snapshot taken by a Claude Code hook.
- `allChanges` mode: compares every file with Git HEAD, including your own edits.
- "cdiff: Install the Claude Code hook" and "cdiff: Remove the Claude Code hook" commands. They show a confirmation and keep a backup of `settings.json`.
