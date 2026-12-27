import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cloneBareRepo } from '../init.js';
import { fetchWorktree, getWorktreePushStatus, pullWorktree } from '../remote.js';
import { listRefs } from '../commits.js';
import { createManagedWorktree } from '../worktrees.js';

let dir: string;
let upstream: string;
let root: string;
let worktrees: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd }).toString().trim();
}

function commitUpstream(subject: string): string {
  writeFileSync(join(upstream, 'file.txt'), subject);
  git(upstream, 'add', '.');
  git(upstream, '-c', 'user.email=t@t.test', '-c', 'user.name=T', 'commit', '-m', subject);
  return git(upstream, 'rev-parse', 'HEAD');
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sg-clone-test-')));
  upstream = join(dir, 'upstream');
  root = join(dir, 'root');
  worktrees = join(dir, 'worktrees');
  mkdirSync(upstream);
  mkdirSync(worktrees);
  git(upstream, 'init', '-b', 'main');
  return () => rmSync(dir, { recursive: true, force: true });
});

describe('cloned projects', () => {
  it('sees remote branches, and new commits after a fetch', async () => {
    commitUpstream('first');
    await cloneBareRepo(upstream, root);
    const { refs, defaultRemoteBranch } = await listRefs(root);
    expect(refs.map(r => r.fullName)).toContain('refs/remotes/origin/main');
    expect(defaultRemoteBranch).toBe('origin/main');

    const second = commitUpstream('second');
    expect((await fetchWorktree(root)).updatedRefCount).toBe(1);
    expect(git(root, 'rev-parse', 'origin/main')).toBe(second);
    expect((await fetchWorktree(root)).updatedRefCount).toBe(0);
  });

  it('repairs a clone made without a fetch refspec', async () => {
    commitUpstream('first');
    git(dir, 'clone', '--bare', upstream, root);
    await fetchWorktree(root);
    expect(git(root, 'rev-parse', 'origin/main')).toBe(git(upstream, 'rev-parse', 'HEAD'));
  });

  it('opens an existing branch in a worktree that can be pulled', async () => {
    commitUpstream('first');
    await cloneBareRepo(upstream, root);
    const { worktreePath, fromRef } = await createManagedWorktree(root, worktrees, 'HEAD', 'main');
    expect(fromRef).toBe('main');
    const second = commitUpstream('second');
    await pullWorktree(worktreePath);
    expect(git(worktreePath, 'rev-parse', 'HEAD')).toBe(second);
  });

  it('does not track the branch a new one starts from', async () => {
    commitUpstream('first');
    await cloneBareRepo(upstream, root);
    const created = await createManagedWorktree(root, worktrees, 'origin/main', 'feature');
    expect((await getWorktreePushStatus(created.worktreePath)).upstream).toBeNull();
  });

  it('tracks a remote branch checked out under its own name', async () => {
    commitUpstream('first');
    await cloneBareRepo(upstream, root);
    git(upstream, 'branch', 'later');
    await fetchWorktree(root);
    const created = await createManagedWorktree(root, worktrees, 'origin/later', 'later');
    expect((await getWorktreePushStatus(created.worktreePath)).upstream).toBe('origin/later');
  });

  it('creates the first worktree of an empty repository', async () => {
    await cloneBareRepo(upstream, root);
    const { worktreePath } = await createManagedWorktree(root, worktrees, 'HEAD', 'main');
    expect(git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
  });
});
