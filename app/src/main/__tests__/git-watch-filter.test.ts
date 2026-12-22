import { describe, it, expect } from 'vitest';
import { isNoisyGitAdminPath } from '../git-watch-filter.js';

const root = '/ws/.sproutgit/root';

describe('isNoisyGitAdminPath', () => {
  it.each([
    `${root}/worktrees/feature/index`,
    `${root}/worktrees/feature/index.lock`,
    `${root}/worktrees/feature/logs/HEAD`,
    `${root}/worktrees/feature/logs`,
    `${root}/refs/heads/main.lock`,
    'C:\\ws\\.sproutgit\\root\\worktrees\\feature\\index',
    'C:\\ws\\.sproutgit\\root\\worktrees\\feature\\logs\\HEAD',
  ])('ignores %s', p => {
    expect(isNoisyGitAdminPath(p)).toBe(true);
  });

  it.each([
    `${root}/worktrees/feature`,
    `${root}/worktrees/feature/HEAD`,
    `${root}/worktrees/feature/gitdir`,
    `${root}/worktrees/feature/locked`,
    // a worktree or branch that happens to be named like a noisy file
    `${root}/worktrees/index`,
    `${root}/worktrees/logs`,
    `${root}/worktrees/logs/HEAD`,
    `${root}/refs/heads/index`,
    `${root}/refs/heads/logs`,
    'C:\\ws\\.sproutgit\\root\\worktrees\\feature\\HEAD',
  ])('keeps %s', p => {
    expect(isNoisyGitAdminPath(p)).toBe(false);
  });
});
