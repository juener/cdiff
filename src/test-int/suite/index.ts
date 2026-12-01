import * as path from 'path';
import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: true, timeout: 30000 });
  // The screenshot run only takes pictures. It skips the behaviour tests, so the workspace stays clean.
  const suite = process.env.CDIFF_SCREENSHOTS_DIR ? 'screenshots.test.js' : 'extension.test.js';
  mocha.addFile(path.resolve(__dirname, suite));
  return new Promise((resolve, reject) => {
    mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} test(s) failed`)) : resolve()));
  });
}
