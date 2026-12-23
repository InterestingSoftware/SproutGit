import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getGitConfig, setGitConfig } from '../config.js';

// Point global git config at a throwaway home so the test never touches the
// real ~/.gitconfig. HOME covers POSIX, USERPROFILE covers Windows.
describe('getGitConfig / setGitConfig', () => {
  let home: string;
  const saved = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };

  beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(), 'sg-config-test-')));
    process.env['HOME'] = home;
    process.env['USERPROFILE'] = home;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(home, { recursive: true, force: true });
  });

  // simple-git 4 refuses writes to editor/tool-command keys unless they are
  // explicitly allow-listed — these are what Settings → Git writes.
  it.each([
    ['user.name', 'Test User'],
    ['core.editor', 'code --wait'],
    ['diff.tool', 'vscode'],
    ['merge.tool', 'vscode'],
    ['difftool.vscode.cmd', 'code --wait --diff "$LOCAL" "$REMOTE"'],
    ['mergetool.vscode.cmd', 'code --wait "$MERGED"'],
  ])('writes and reads back %s', async (key, value) => {
    await setGitConfig(key, value);
    expect(await getGitConfig(key)).toBe(value);
  });

  it('unsets a key when given an empty value', async () => {
    await setGitConfig('core.editor', 'vim');
    await setGitConfig('core.editor', '');
    expect(await getGitConfig('core.editor')).toBe('');
  });
});
