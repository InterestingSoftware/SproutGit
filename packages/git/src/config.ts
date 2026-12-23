import { simpleGit } from 'simple-git';
import { baseGitOptions } from './client.js';

/**
 * Global config keys the Settings → Git panel reads and writes. simple-git 4
 * refuses writes to editor/tool-command keys unless they're named here, and
 * listing them also keeps the `GIT_SET_CONFIG` IPC call from writing any other
 * key.
 */
const ALLOWED_CONFIG_KEYS = [
  'user.name',
  'user.email',
  'core.editor',
  'diff.tool',
  'merge.tool',
  'difftool.*.cmd',
  'mergetool.*.cmd',
];

function configGit() {
  return simpleGit(baseGitOptions({ allowConfig: ALLOWED_CONFIG_KEYS }));
}

/** Read a git config value globally (falls back to empty string if not set). */
export async function getGitConfig(key: string): Promise<string> {
  try {
    const git = configGit();
    const value = await git.raw(['config', '--global', '--get', key]);
    return value.trim();
  } catch {
    return '';
  }
}

/** Write a git config value globally. Pass null/empty to unset. */
export async function setGitConfig(key: string, value: string | null | undefined): Promise<void> {
  const git = configGit();
  if (!value?.trim()) {
    try {
      await git.raw(['config', '--global', '--unset', key]);
    } catch {
      // ignore "not set" errors
    }
  } else {
    await git.raw(['config', '--global', key, value.trim()]);
  }
}
