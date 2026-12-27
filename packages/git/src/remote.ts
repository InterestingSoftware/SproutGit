import { type WorktreePushStatus, type PushBranchResult, type FetchSummary } from '@sproutgit/types';
import { gitForPath } from './client.js';

/**
 * `git clone --bare` leaves its remote without a fetch refspec, so every later
 * fetch succeeds without updating anything. Gives such remotes the refspec a
 * normal clone has, then fetches them so their branches appear.
 */
export async function ensureFetchRefspecs(repoPath: string): Promise<void> {
  const git = gitForPath(repoPath, { slow: true });
  for (const { name } of await git.getRemotes(false)) {
    // Exits with 1 and prints nothing when it isn't set, which simple-git doesn't treat as an error.
    if ((await git.raw(['config', '--get-all', `remote.${name}.fetch`])).trim()) continue;
    await git.raw(['config', `remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${name}/*`]);
    await git.raw(['fetch', name]);
    try {
      await git.raw(['remote', 'set-head', name, '--auto']);
    } catch {
      // An empty remote has no default branch yet.
    }
  }
}

/**
 * Fetches latest refs from all remotes for a worktree.
 *
 * Returns a `FetchSummary` rather than `void` so the caller can tell apart
 * three outcomes that would otherwise all look like an identical resolved
 * promise: no remotes configured at all (fetch is skipped — running
 * `git fetch --all` with zero remotes is a silent, meaningless no-op),
 * everything already up to date, or N ref(s) actually updated/pruned. This
 * is what makes fetch look like it "doesn't do anything" even when it
 * succeeded — a bare success with no information isn't distinguishable
 * from nothing having happened.
 */
export async function fetchWorktree(worktreePath: string): Promise<FetchSummary> {
  const git = gitForPath(worktreePath, { slow: true });

  const remotes = await git.getRemotes(false);
  if (remotes.length === 0) {
    return { worktreePath, hadNoRemotes: true, updatedRefCount: 0, prunedRefCount: 0 };
  }

  const before = await listRemoteRefs(worktreePath);
  await ensureFetchRefspecs(worktreePath);
  await git.fetch(['--all', '--prune']);
  const after = await listRemoteRefs(worktreePath);
  return {
    worktreePath,
    hadNoRemotes: false,
    updatedRefCount: [...after].filter(([ref, sha]) => before.get(ref) !== sha).length,
    prunedRefCount: [...before.keys()].filter(ref => !after.has(ref)).length,
  };
}

/** Remote-tracking branches and tags, by the object they point at. Leaves out `origin/HEAD`, which only mirrors another ref. */
async function listRemoteRefs(repoPath: string): Promise<Map<string, string>> {
  const raw = await gitForPath(repoPath).raw(['for-each-ref', '--format=%(if)%(symref)%(then)%(else)%(refname) %(objectname)%(end)', 'refs/remotes', 'refs/tags']);
  return new Map(raw.split('\n').filter(Boolean).map(line => {
    const separator = line.lastIndexOf(' ');
    return [line.slice(0, separator), line.slice(separator + 1).trim()] as const;
  }));
}

/**
 * Pulls (fast-forward only) from the tracking upstream.
 */
export async function pullWorktree(worktreePath: string): Promise<void> {
  const git = gitForPath(worktreePath, { slow: true });
  await git.pull(['--ff-only']);
}

/**
 * Pushes the current branch to its upstream (or publishes to `publishRemote`).
 */
export async function pushWorktreeBranch(
  worktreePath: string,
  publishRemote?: string | null
): Promise<PushBranchResult> {
  const git = gitForPath(worktreePath, { slow: true });
  const status = await git.status();
  const branch = status.current ?? '';

  let upstream = status.tracking;
  let published = false;

  if (!upstream && publishRemote) {
    // First push — set upstream automatically.
    await git.raw(['push', '--set-upstream', publishRemote, branch]);
    upstream = `${publishRemote}/${branch}`;
    published = true;
  } else {
    await git.push();
  }

  return { worktreePath, branch, upstream: upstream ?? null, published };
}

/**
 * Returns the fetch URL for a named remote (defaults to "origin"), or null
 * if the worktree has no remotes / the named remote doesn't exist. Falls
 * back to the first configured remote when the named one is missing.
 */
export async function getRemoteUrl(worktreePath: string, remoteName = 'origin'): Promise<string | null> {
  const git = gitForPath(worktreePath);
  const remotes = await git.getRemotes(true);
  const remote = remotes.find(r => r.name === remoteName) ?? remotes[0];
  return remote?.refs.fetch ?? null;
}

/**
 * Returns a summary of the push state for the current branch:
 * whether it has an upstream, which remotes are available, etc.
 */
export async function getWorktreePushStatus(worktreePath: string): Promise<WorktreePushStatus> {
  const git = gitForPath(worktreePath);
  // Polled, so read without taking index.lock (see getWorktreeStatus).
  const status = parseBranchHeader(
    await git.raw(['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=no']),
  );

  const remoteRaw = await git.getRemotes(false);
  const remotes = remoteRaw.map(r => r.name);

  // Heuristic: prefer "origin" if it exists, otherwise the first remote.
  const suggestedRemote = remotes.includes('origin') ? 'origin' : (remotes[0] ?? null);

  return {
    worktreePath,
    branch: status.current ?? null,
    upstream: status.tracking ?? null,
    remotes,
    suggestedRemote,
    detached: status.detached,
  };
}

/** Parses the `# branch.*` header lines of `git status --porcelain=v2 --branch`. */
function parseBranchHeader(raw: string): { current: string | null; tracking: string | null; detached: boolean } {
  let current: string | null = null;
  let tracking: string | null = null;
  for (const line of raw.split('\n')) {
    if (line.startsWith('# branch.head ')) current = line.slice('# branch.head '.length).trim();
    else if (line.startsWith('# branch.upstream ')) tracking = line.slice('# branch.upstream '.length).trim();
  }
  const detached = current === '(detached)';
  return { current: detached ? 'HEAD' : current, tracking, detached };
}
