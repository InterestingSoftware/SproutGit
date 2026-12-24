import type { HookProgressEvent, WorkspaceHookTrigger } from '@sproutgit/types';

export type HookRun = {
  runId: string;
  hookName: string;
  trigger: WorkspaceHookTrigger;
  worktreePath: string;
  /** `detached`: started in a terminal that stays open, so there is no completion to wait for. */
  state: 'running' | 'detached' | 'success' | 'failed';
  errorMessage: string | null;
  startedAt: number;
  endedAt: number | null;
  /** Dismissed while still running. It comes back only if it fails. */
  hidden: boolean;
};

export type HookProgressAction =
  | { type: 'event'; event: HookProgressEvent; now: number }
  | { type: 'dismiss' }
  | { type: 'clear-settled' };

export function hookProgressReducer(runs: HookRun[], action: HookProgressAction): HookRun[] {
  switch (action.type) {
    case 'dismiss':
      return runs.filter(r => r.state === 'running').map(r => ({ ...r, hidden: true }));
    case 'clear-settled':
      return runs.filter(r => r.state === 'running' || r.state === 'failed');
    case 'event':
      return applyEvent(runs, action.event, action.now);
  }
}

function applyEvent(runs: HookRun[], event: HookProgressEvent, now: number): HookRun[] {
  const { runId, hookName, trigger, worktreePath } = event;
  if (event.phase === 'skipped') return runs;

  if (event.phase === 'start') {
    const state = event.keepOpenOnCompletion ? 'detached' : 'running';
    return [...runs, {
      runId, hookName, trigger, worktreePath, state,
      errorMessage: null, startedAt: now, endedAt: null, hidden: false,
    }];
  }

  if (event.status === 'closed') return runs.filter(r => r.runId !== runId);
  if (event.status === 'success') {
    return runs.map(r => r.runId === runId ? { ...r, state: 'success', endedAt: now } : r);
  }
  // A failure must always be visible, even if its row is already gone.
  const startedAt = runs.find(r => r.runId === runId)?.startedAt ?? now;
  return [...runs.filter(r => r.runId !== runId), {
    runId, hookName, trigger, worktreePath, state: 'failed',
    errorMessage: event.errorMessage, startedAt, endedAt: now, hidden: false,
  }];
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
