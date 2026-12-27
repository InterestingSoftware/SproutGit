export { getGitInfo, gitForPath } from './client.js';
export { getGitConfig, setGitConfig } from './config.js';
export {
  listWorktrees,
  createManagedWorktree,
  createFirstManagedWorktree,
  addWorktreeForExistingBranch,
  deleteManagedWorktree,
  restoreDeletedWorktree,
} from './worktrees.js';
export { getCommitGraph, countCommits, listRefs, getRecentCommitSubjects } from './commits.js';
export {
  getWorktreeStatus,
  stageFiles,
  unstageFiles,
  stageHunk,
  unstageHunk,
  createCommit,
  checkoutWorktree,
  resetWorktreeBranch,
} from './staging.js';
export {
  fetchWorktree,
  pullWorktree,
  pushWorktreeBranch,
  getWorktreePushStatus,
  getRemoteUrl,
} from './remote.js';
export { getDiffFiles, getDiffContent, getWorkingDiff, getStagedDiff, getUnstagedFileDiff } from './diff.js';
export { initBareRepo, cloneBareRepo } from './init.js';
export {
  assertConvertible,
  convertToBareWithWorktree,
  DirtyWorkingTreeError,
  DetachedHeadError,
  NotStandaloneRepoError,
  ConversionRollbackFailedError,
} from './convert.js';
export { isBareRepoPath } from './bare.js';
export { getWorktreeHealth, getWorktreesHealth } from './health.js';
export { createStash, listStashes, applyStash, popStash, dropStash } from './stash.js';
export { cherryPickCommit, CherryPickConflictError } from './cherry-pick.js';
export { getConflictFileContent } from './conflicts.js';
export { readIssueTrackerFile } from './issuetracker.js';
export { waitForIdleRepo } from './pending-ops.js';
