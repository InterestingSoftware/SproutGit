import { useEffect, useReducer, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, TerminalSquare, X } from 'lucide-react';
import type { HookProgressEvent } from '@sproutgit/types';
import { formatElapsed, hookProgressReducer, type HookRun } from '../hook-progress.js';
import { triggerLabel } from './WorkspaceHooksModal.js';

const SETTLED_DISMISS_MS = 4000;

const STATE_ICONS: Record<HookRun['state'], React.ReactNode> = {
  running: <Loader2 size={14} className="animate-spin text-(--sg-primary)" />,
  detached: <TerminalSquare size={14} className="text-(--sg-text-dim)" />,
  success: <CheckCircle2 size={14} className="text-(--sg-primary)" />,
  failed: <AlertCircle size={14} className="text-(--sg-danger)" />,
};

function title(runs: HookRun[]): string {
  const running = runs.filter(r => r.state === 'running').length;
  if (running > 0) return running === 1 ? 'Running hook' : `Running ${running} hooks`;
  const failed = runs.filter(r => r.state === 'failed').length;
  if (failed > 0) return failed === 1 ? 'Hook failed' : `${failed} hooks failed`;
  return runs.some(r => r.state === 'success') ? 'Hooks finished' : 'Hook started';
}

/** Managed worktrees keep their whole folder name, since `feature/login` nests as `feature/` + `login`. */
function worktreeName(path: string): string {
  const managed = path.split(/[/\\]\.sproutgit[/\\]worktrees[/\\]/)[1];
  return managed?.replaceAll('\\', '/') ?? path.split(/[/\\]/).pop() ?? path;
}

function HookRunRow({ run, now }: { run: HookRun; now: number }) {
  return (
    <li
      className="sg-hook-progress-row flex items-start gap-2.5 px-3 py-2"
      data-testid="hook-progress-row"
      data-hook-name={run.hookName}
      data-state={run.state}
    >
      <span className="shrink-0 mt-0.5">{STATE_ICONS[run.state]}</span>
      <div className="flex-1 min-w-0">
        <div className="text-[13px] text-(--sg-text) truncate" title={run.hookName}>{run.hookName}</div>
        <div className="text-[11px] text-(--sg-text-faint) truncate" title={run.worktreePath}>
          {triggerLabel(run.trigger)} · {worktreeName(run.worktreePath)}
        </div>
        {run.state === 'detached' && (
          <div className="text-[11px] text-(--sg-text-dim)">Running in a terminal that stays open</div>
        )}
        {run.state === 'failed' && (
          <div className="text-[11px] text-(--sg-danger) break-words" role="alert">
            {run.errorMessage ?? 'Hook failed'}
          </div>
        )}
      </div>
      {run.state !== 'detached' && (
        // Hidden from screen readers so the live region doesn't announce every tick.
        <span className="shrink-0 text-[11px] tabular-nums text-(--sg-text-faint) mt-0.5" aria-hidden>
          {formatElapsed((run.endedAt ?? now) - run.startedAt)}
        </span>
      )}
    </li>
  );
}

type Props = {
  /** Subscribes to hook progress events and returns an unsubscribe function. */
  subscribe: (callback: (event: HookProgressEvent) => void) => () => void;
};

/**
 * Shows lifecycle hooks as they run, in the bottom-right corner. Successful
 * runs clear themselves; failures stay until dismissed, because the hook's
 * terminal tab closes as soon as its script exits.
 */
export function HookProgressOverlay({ subscribe }: Props) {
  const [runs, dispatch] = useReducer(hookProgressReducer, []);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => subscribe(event => {
    const receivedAt = Date.now();
    setNow(receivedAt);
    dispatch({ type: 'event', event, now: receivedAt });
  }), [subscribe]);

  const visible = runs.filter(r => !r.hidden);
  const anyRunning = visible.some(r => r.state === 'running');
  const anySettled = visible.some(r => r.state === 'success' || r.state === 'detached');

  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  // Finished rows stay while later hooks in the sequence are still running.
  // Depends on `runs` so each new event restarts the countdown.
  useEffect(() => {
    if (anyRunning || !anySettled) return;
    const timer = setTimeout(() => dispatch({ type: 'clear-settled' }), SETTLED_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [anyRunning, anySettled, runs]);

  if (visible.length === 0) return null;

  return (
    <section
      className="sg-hook-progress fixed bottom-5 right-5 z-300 w-[300px] rounded-[10px] border border-(--sg-border) bg-(--sg-surface) shadow-[0_8px_24px_rgba(0,0,0,0.18)] overflow-hidden"
      aria-label="Hook progress"
      aria-live="polite"
      data-testid="hook-progress-overlay"
    >
      <header className="flex items-center justify-between pl-3 pr-1.5 py-1.5 border-b border-(--sg-border)">
        <span className="text-xs font-medium text-(--sg-text-dim)">{title(visible)}</span>
        <button
          type="button"
          className="inline-flex items-center justify-center p-1 bg-transparent border-none cursor-pointer text-(--sg-text-faint) rounded-[5px] hover:bg-(--sg-surface-raised) hover:text-(--sg-text) transition-colors"
          onClick={() => dispatch({ type: 'dismiss' })}
          aria-label="Dismiss hook progress"
          data-testid="btn-dismiss-hook-progress"
        >
          <X size={13} />
        </button>
      </header>
      <ul className="m-0 p-0 list-none max-h-[240px] overflow-y-auto">
        {visible.map(run => <HookRunRow key={run.runId} run={run} now={now} />)}
      </ul>
    </section>
  );
}
