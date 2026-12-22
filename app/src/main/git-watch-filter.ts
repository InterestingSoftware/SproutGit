
/**
 * True for paths under a bare repo's `worktrees/<name>/` (or `refs/`) admin
 * dirs that git rewrites during *read-only* operations, so watching them
 * would only produce noise.
 *
 * The important one is `index`: `git status` refreshes the index's stat cache
 * and rewrites it (via `index.lock` → rename). The sidebar's worktree-health
 * poll runs `git status` in every worktree, so without this filter each poll
 * fired EVENT_WORKTREE_CHANGED, which invalidated the health query, which ran
 * `git status` again — a feedback loop of dozens of git spawns per second.
 * On macOS/Windows (native recursive fs.watch) that pegged the app and could
 * exhaust the process table (`spawn git EAGAIN`).
 *
 * Changes that matter — a worktree admin dir being added/removed, its `HEAD`
 * moving, `locked`/`gitdir` changing, or a ref being written — are unaffected:
 * the final rename onto the real file still fires.
 */
export function isNoisyGitAdminPath(path: string): boolean {
  const segments = path.split(/[\\/]/).filter(Boolean);
  const name = segments.at(-1) ?? '';
  // git never allows a ref or worktree name ending in `.lock`, so these are
  // always transient lock files.
  if (name.endsWith('.lock')) return true;
  // Everything else is only noisy *inside* a worktree admin dir
  // (`worktrees/<name>/...`), so a branch or worktree that happens to be
  // called `index` or `logs` is still picked up.
  const wt = segments.lastIndexOf('worktrees');
  if (wt === -1 || segments.length <= wt + 2) return false;
  // Reflogs (`logs/HEAD`) change on every commit/checkout, but those also
  // move `HEAD` or a ref, which is what we actually react to.
  return name === 'index' || segments[wt + 2] === 'logs';
}
