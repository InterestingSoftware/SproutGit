import { useState } from 'react';
import { ChevronRight, Pencil, Terminal, Wrench } from 'lucide-react';
import type { ChatToolDiff, ChatToolUse } from '@sproutgit/types';
import { formatDuration, summarizeSteps, type ToolStep } from './transcript.js';

/** While the agent works through a long run of tools, only this many of the latest stay listed. */
const LIVE_ROWS = 3;

/** Longest output put on screen; the rest is noted, not rendered. */
const MAX_OUTPUT_CHARS = 20_000;

function clip(text: string): string {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… ${text.length - MAX_OUTPUT_CHARS} more characters not shown`
    : text;
}

function displayPath(path: string, worktreePath: string): string {
  return path.startsWith(worktreePath) ? path.slice(worktreePath.length).replace(/^[\\/]/, '') || path : path;
}

function Chevron({ open }: { open: boolean }) {
  return <ChevronRight size={12} className={`shrink-0 text-(--sg-text-dim) transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />;
}

function DiffBlock({ diff, worktreePath, showPath }: { diff: ChatToolDiff; worktreePath: string; showPath: boolean }) {
  return (
    <div>
      {showPath && <div className="mb-1 text-(--sg-text-dim)">{displayPath(diff.path, worktreePath)}</div>}
      <div className="max-h-[220px] overflow-auto whitespace-pre">
        {clip(diff.text).split('\n').map((line, i) => (
          <div key={i} className={line.startsWith('+') ? 'text-(--sg-primary)' : line.startsWith('-') ? 'text-(--sg-danger)' : 'text-(--sg-text-dim)'}>
            {line || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Everything known about a tool call: its full command, its changes, or failing both its raw input; then its output. */
export function ToolDetails({ toolUse, worktreePath }: { toolUse: ChatToolUse; worktreePath: string }) {
  const { command, diffs, input, output, status } = toolUse;
  const hasInput = typeof input === 'object' && input !== null && Object.keys(input).length > 0;
  return (
    <div className="space-y-2 bg-(--sg-bg) px-3 py-2.5 font-mono text-[11px] leading-relaxed text-(--sg-text)" data-testid="chat-tool-details">
      {command !== undefined && (
        <div className="max-h-[220px] overflow-y-auto whitespace-pre-wrap wrap-anywhere">
          <span className="select-none text-(--sg-text-dim)">$ </span>{command}
        </div>
      )}
      {diffs?.map((diff, i) => <DiffBlock key={i} diff={diff} worktreePath={worktreePath} showPath={diffs.length > 1} />)}
      {command === undefined && !diffs && hasInput && (
        <div className="max-h-[220px] overflow-auto whitespace-pre-wrap wrap-anywhere text-(--sg-text-dim)">{JSON.stringify(input, null, 2)}</div>
      )}
      {output && (
        <div className={`max-h-[220px] overflow-auto whitespace-pre ${status === 'failed' ? 'text-(--sg-danger)' : 'text-(--sg-text-dim)'}`} data-testid="chat-tool-output">
          {clip(output)}
        </div>
      )}
      {!output && status === 'completed' && command !== undefined && <div className="text-(--sg-text-dim)">No output</div>}
    </div>
  );
}

type ListProps = {
  steps: ToolStep[];
  worktreePath: string;
  /** The tool the user is being asked about, which hasn't started yet. */
  awaitingId?: string | undefined;
};

function stepMeta(step: ToolStep, awaiting: boolean): string {
  if (awaiting) return 'Waiting';
  if (step.status === 'running') return 'Running';
  if (step.status === 'stopped') return 'Stopped';
  if (step.status === 'failed') return 'Failed';
  if (step.diffs) {
    const added = step.diffs.reduce((n, d) => n + d.added, 0);
    const removed = step.diffs.reduce((n, d) => n + d.removed, 0);
    return [added > 0 && `+${added}`, removed > 0 && `−${removed}`].filter(Boolean).join(' ');
  }
  const duration = (step.endedAt ?? 0) - step.startedAt;
  return duration >= 100 ? formatDuration(duration) : '';
}

function StepRow({ step, worktreePath, awaiting }: { step: ToolStep; worktreePath: string; awaiting: boolean }) {
  const [open, setOpen] = useState(false);
  const Icon = step.command !== undefined ? Terminal : step.diffs ? Pencil : Wrench;
  const tone = step.status === 'failed' ? 'text-(--sg-danger)' : awaiting ? 'text-(--sg-warning)' : step.status === 'running' ? 'text-(--sg-primary)' : 'text-(--sg-text-dim)';
  const firstDiff = step.diffs?.[0];
  let label = step.title.replace(/`/g, '');
  if (step.command !== undefined) label = step.command.trim().replace(/\s*\n\s*/g, ' ');
  else if (firstDiff) label = displayPath(firstDiff.path, worktreePath) + (step.diffs!.length > 1 ? ` and ${step.diffs!.length - 1} more` : '');

  return (
    <div className="border-t border-(--sg-border) first:border-t-0" data-testid="chat-tool-use" data-status={step.status}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="flex min-h-8 w-full cursor-pointer items-center gap-2 border-none bg-transparent px-2.5 text-left text-xs text-(--sg-text) hover:bg-(--sg-surface-raised)"
      >
        <Icon size={13} className={`shrink-0 ${tone}`} />
        {firstDiff && <span className="shrink-0 text-(--sg-text-dim)">{firstDiff.created ? 'Created' : 'Edited'}</span>}
        <span className={`min-w-0 flex-1 truncate ${step.command !== undefined || firstDiff ? 'font-mono text-[11px]' : ''}`}>{label}</span>
        <span className={`shrink-0 text-[11px] tabular-nums ${tone}`}>{stepMeta(step, awaiting)}</span>
        <Chevron open={open} />
      </button>
      {open && <div className="border-t border-(--sg-border)"><ToolDetails toolUse={step} worktreePath={worktreePath} /></div>}
    </div>
  );
}

function StepList({ steps, worktreePath, awaitingId }: ListProps) {
  return (
    <div className="overflow-hidden rounded-lg border border-(--sg-border) bg-(--sg-surface)">
      {steps.map(step => <StepRow key={step.id} step={step} worktreePath={worktreePath} awaiting={step.id === awaitingId} />)}
    </div>
  );
}

function FoldedSteps({ steps, worktreePath, awaitingId }: ListProps) {
  const [open, setOpen] = useState(false);
  const failed = steps.filter(s => s.status === 'failed').length;
  return (
    <div className="space-y-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="flex min-h-7 cursor-pointer items-center gap-2 border-none bg-transparent p-0 text-left text-xs text-(--sg-text-dim) hover:text-(--sg-text)"
        data-testid="chat-tool-group"
      >
        <Chevron open={open} />
        <span>{summarizeSteps(steps)}</span>
        {failed > 0 && <span className="font-semibold text-(--sg-danger)">{failed} failed</span>}
      </button>
      {open && <StepList steps={steps} worktreePath={worktreePath} awaitingId={awaitingId} />}
    </div>
  );
}

/**
 * A run of consecutive tool calls. While it is `live` (the agent is still
 * adding to it) the latest calls stay listed; afterwards the run folds into a
 * one-line summary.
 */
export function ToolSteps({ steps, live, worktreePath, awaitingId }: ListProps & { live: boolean }) {
  if (steps.length === 1) return <StepList steps={steps} worktreePath={worktreePath} awaitingId={awaitingId} />;
  if (!live) return <FoldedSteps steps={steps} worktreePath={worktreePath} awaitingId={awaitingId} />;
  const earlier = steps.length > LIVE_ROWS + 1 ? steps.slice(0, -LIVE_ROWS) : [];
  return (
    <div className="space-y-1">
      {earlier.length > 0 && <FoldedSteps steps={earlier} worktreePath={worktreePath} awaitingId={awaitingId} />}
      <StepList steps={steps.slice(earlier.length)} worktreePath={worktreePath} awaitingId={awaitingId} />
    </div>
  );
}
