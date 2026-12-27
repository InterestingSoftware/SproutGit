import { type StashEntry, type StashListResult } from '@sproutgit/types';
import type { SimpleGit } from 'simple-git';
import { gitForPath } from './client.js';

/**
 * Creates a stash of the current working-tree + index state.
 * Uses `stash push` (not the deprecated `stash save`) so an optional
 * message can be attached without relying on positional-arg parsing.
 * Includes untracked files (`-u`) — the UI's "changes to stash" check counts
 * untracked files too, so without `-u` a stash of an untracked-only change
 * would silently no-op ("No local changes to save") while still reporting
 * success.
 */
export async function createStash(worktreePath: string, message?: string): Promise<void> {
  const git = gitForPath(worktreePath);
  const args = message ? ['push', '-u', '-m', message] : ['push', '-u'];
  await git.stash(args);
}

/**
 * Lists all stashes for the worktree, newest first (matching `git stash list`
 * order). `entry.ref` (e.g. `stash@{0}`) is for display; apply/pop/drop take
 * `entry.hash`, since positions move.
 */
export async function listStashes(worktreePath: string): Promise<StashListResult> {
  const git = gitForPath(worktreePath);
  const result = await git.stashList();

  const stashes: StashEntry[] = result.all.map((entry, index) => ({
    index,
    ref: `stash@{${index}}`,
    hash: entry.hash,
    message: entry.message,
    date: entry.date,
  }));

  return { worktreePath, stashes };
}

/**
 * Turns a stash's commit hash into its current `stash@{n}`. Every worktree
 * shares one stash list, so positions shift whenever any of them stashes, and
 * a position read earlier can point at someone else's work.
 */
async function resolveStashRef(git: SimpleGit, hash: string): Promise<string> {
  const hashes = (await git.raw(['stash', 'list', '--format=%H'])).split('\n').map(line => line.trim());
  const index = hashes.indexOf(hash);
  if (index === -1) throw new Error('That stash no longer exists.');
  return `stash@{${index}}`;
}

/**
 * Applies a stash, identified by its commit hash, without removing it from the stash list.
 */
export async function applyStash(worktreePath: string, hash: string): Promise<void> {
  const git = gitForPath(worktreePath);
  await git.stash(['apply', await resolveStashRef(git, hash)]);
}

/**
 * Applies a stash and removes it from the stash list if the apply succeeds.
 * (If it conflicts, git leaves the stash entry in place — same as the CLI.)
 */
export async function popStash(worktreePath: string, hash: string): Promise<void> {
  const git = gitForPath(worktreePath);
  await git.stash(['pop', await resolveStashRef(git, hash)]);
}

/**
 * Deletes a stash entry without applying it.
 */
export async function dropStash(worktreePath: string, hash: string): Promise<void> {
  const git = gitForPath(worktreePath);
  await git.stash(['drop', await resolveStashRef(git, hash)]);
}
