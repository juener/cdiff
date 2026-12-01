import { execFile } from 'child_process';
import * as path from 'path';

export type HeadResult =
  | { kind: 'ok'; text: string }
  /** In a Git repository, but the file is not in HEAD (new, or ignored). */
  | { kind: 'untracked' }
  /** Not inside a Git repository. */
  | { kind: 'no-repo' };

function run(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

/** Content of the file in HEAD. Git commands run in the file's folder, so the path is always "./name". */
export async function readHead(filePath: string): Promise<HeadResult> {
  const cwd = path.dirname(filePath);
  const name = `./${path.basename(filePath)}`;
  try {
    return { kind: 'ok', text: await run(['show', `HEAD:${name}`], cwd) };
  } catch {
    try {
      await run(['rev-parse', '--is-inside-work-tree'], cwd);
      return { kind: 'untracked' };
    } catch {
      return { kind: 'no-repo' };
    }
  }
}
