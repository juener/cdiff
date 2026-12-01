import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { runTests } from '@vscode/test-electron';

/**
 * Runs the integration tests in a separate VS Code instance with its own profile and
 * extensions folder, and a throwaway Git repository as the workspace.
 * Set CDIFF_TEST_DIR to choose where the temporary files go.
 */
async function main(): Promise<void> {
  const base = process.env.CDIFF_TEST_DIR ?? os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(base, 'cdiff-int-'));
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(workspace);
  execFileSync('git', ['init', '-q'], { cwd: workspace });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: workspace });
  execFileSync('git', ['config', 'user.name', 'cdiff test'], { cwd: workspace });
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'one\ntwo\nthree\nfour\n');
  execFileSync('git', ['add', '.'], { cwd: workspace });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: workspace });

  // Snapshots from the Claude Code hook go to a throwaway folder, never to the real ~/.cache/cdiff.
  process.env.CDIFF_DIR = path.join(workDir, 'cache');

  const userData = path.join(workDir, 'user-data');
  // `npm run screenshots` passes --screenshots: only the pictures are taken, into media/screenshots.
  const screenshots = process.argv.includes('--screenshots');
  if (screenshots) {
    process.env.CDIFF_SCREENSHOTS_DIR = path.resolve(__dirname, '../../media/screenshots');
    // Screenshot run: open maximized, with no welcome page, and in the mode the listing shows.
    fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'User', 'settings.json'),
      JSON.stringify({
        'window.newWindowDimensions': 'maximized',
        'workbench.startupEditor': 'none',
        'cdiff.mode': 'claudeEdits',
      }, null, 2),
    );
  }

  await runTests({
    version: '1.90.2',
    extensionDevelopmentPath: path.resolve(__dirname, '../..'),
    extensionTestsPath: path.resolve(__dirname, './suite/index'),
    launchArgs: [
      workspace,
      '--user-data-dir', userData,
      '--extensions-dir', path.join(workDir, 'extensions'),
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
    ],
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
