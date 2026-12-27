import { simpleGit } from 'simple-git';
import { baseGitOptions } from './client.js';
import { ensureFetchRefspecs } from './remote.js';

/** Initialise a bare git repository at the given path. */
export async function initBareRepo(targetPath: string): Promise<void> {
  const git = simpleGit(baseGitOptions({ baseDir: targetPath }));
  await git.init(true);
}

/** Clone a remote repository (as bare) into targetPath. */
export async function cloneBareRepo(
  remoteUrl: string,
  targetPath: string,
  onProgress?: (message: string) => void,
): Promise<void> {
  const git = simpleGit(baseGitOptions(onProgress
    ? { progress({ method, stage, progress }: { method: string; stage: string; progress: number }) {
        onProgress(`${method}: ${stage} ${progress}%`);
      } }
    : {},
  ));
  await git.clone(remoteUrl, targetPath, ['--bare', '--progress']);
  await ensureFetchRefspecs(targetPath);
}
