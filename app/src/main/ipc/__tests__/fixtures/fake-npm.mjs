/**
 * Stands in for npm in acp-adapter-install.test.ts. Answers `view` with a
 * version, and `install` by writing the files npm would, with a bin that runs
 * FAKE_NPM_BIN_SCRIPT.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [command, packageSpec, ...rest] = process.argv.slice(2);
if (command === 'view') {
  console.log('9.8.7');
} else if (command === 'install') {
  const at = packageSpec.lastIndexOf('@');
  const name = packageSpec.slice(0, at);
  const version = packageSpec.slice(at + 1);
  const modules = join(rest[rest.indexOf('--prefix') + 1], 'node_modules');
  mkdirSync(join(modules, name), { recursive: true });
  writeFileSync(join(modules, name, 'package.json'), JSON.stringify({ name, version }));

  const { FAKE_NPM_BIN: bin, FAKE_NPM_BIN_SCRIPT: script } = process.env;
  mkdirSync(join(modules, '.bin'), { recursive: true });
  const shim = join(modules, '.bin', bin);
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(shim, 0o755);
  if (process.platform === 'win32') writeFileSync(`${shim}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`);
  console.log('added 1 package');
} else {
  process.exit(1);
}
