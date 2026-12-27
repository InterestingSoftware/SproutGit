import { useState, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Minus, FilePlus, Pencil, FileMinus, FileText, File, Sparkles } from 'lucide-react';
import { type StatusFileEntry, type WorktreeStatusResult, type CommitMessageGenerateResult, type StashListResult, parseFileDiff, hunkFingerprint } from '@sproutgit/types';
import { Spinner } from './Spinner.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { StashPanel } from './StashPanel.js';
import { highlightCode, highlightLanguageForPath } from '../highlight.js';

// ─── Props ────────────────────────────────────────────────────────────────────

type Props = {
  worktreePath: string;
  branch: string | null;
  /** Async function injected by the caller — calls the Electron IPC. */
  getStatus: (worktreePath: string) => Promise<WorktreeStatusResult>;
  stageFiles: (worktreePath: string, paths: string[]) => Promise<void>;
  unstageFiles: (worktreePath: string, paths: string[]) => Promise<void>;
  /**
   * Stages a single hunk (or, when `lineIndices` is given, only those add/del lines within it).
   * `expected` is the `hunkFingerprint()` of the hunk on screen, so a changed file is caught.
   */
  stageHunk: (worktreePath: string, filePath: string, hunkIndex: number, lineIndices: number[] | null, expected: string) => Promise<void>;
  unstageHunk: (worktreePath: string, filePath: string, hunkIndex: number, lineIndices: number[] | null, expected: string) => Promise<void>;
  createCommit: (worktreePath: string, message: string) => Promise<void>;
  getDiff: (worktreePath: string, staged: boolean, file?: string) => Promise<string>;
  onCommit: () => void;
  onClose: () => void;
  onStatusChange?: (count: number) => void;
  /** Increment from outside to trigger a status reload (e.g. file watcher). */
  refreshSignal?: number;
  onToast?: (message: string, variant: 'success' | 'error') => void;
  /** Runs the configured AI commit-message generator against the staged diff. */
  generateCommitMessage?: (worktreePath: string) => Promise<CommitMessageGenerateResult>;
  listStashes: (worktreePath: string) => Promise<StashListResult>;
  createStash: (worktreePath: string, message?: string) => Promise<void>;
  applyStash: (worktreePath: string, hash: string) => Promise<void>;
  popStash: (worktreePath: string, hash: string) => Promise<void>;
  dropStash: (worktreePath: string, hash: string) => Promise<void>;
};

// ─── Validation ───────────────────────────────────────────────────────────────

function validateCommitMessage(msg: string): string | null {
  const trimmed = msg.trim();
  if (!trimmed) return 'Commit message is required';
  if (trimmed.split('\n', 1)[0]!.trimEnd().length > 72) return 'First line should be 72 characters or fewer';
  return null;
}

/** Unsent commit messages by worktree, kept while the panel is unmounted (another tab or worktree is open). */
const commitDrafts = new Map<string, string>();

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * Staging panel: lists staged/unstaged files, shows diffs, and lets the user
 * commit. All git operations are provided as async prop callbacks — the
 * component itself has no direct IPC dependency.
 *
 * Render it with `key={worktreePath}`: its state belongs to one worktree.
 */
export function StagingPanel({
  worktreePath,
  branch,
  getStatus,
  stageFiles: stageFilesFn,
  unstageFiles: unstageFilesFn,
  stageHunk: stageHunkFn,
  unstageHunk: unstageHunkFn,
  createCommit: createCommitFn,
  getDiff,
  onCommit,
  onClose,
  onStatusChange,
  refreshSignal = 0,
  onToast,
  generateCommitMessage,
  listStashes,
  createStash,
  applyStash,
  popStash,
  dropStash,
}: Props) {
  const qc = useQueryClient();
  const statusKey = ['stagingStatus', worktreePath, refreshSignal] as const;

  // ── Server state ─────────────────────────────────────────────────────

  const { data: statusFiles = [], isLoading: loading, dataUpdatedAt: statusUpdatedAt } = useQuery({
    queryKey: statusKey,
    queryFn: async () => {
      const result = await getStatus(worktreePath);
      onStatusChange?.(result.files.length);
      return result.files as StatusFileEntry[];
    },
    staleTime: 0, // always re-fetch when key changes
    refetchInterval: 3_000, // poll for file changes not caught by the git watcher
    retry: 0,
    // Don't bubble status errors to the global QueryCache.onError toast —
    // transient failures (e.g. worktree deleted mid-flight) are self-healing.
    throwOnError: false,
  });

  const stagedFiles = statusFiles.filter(f => f.indexStatus !== ' ' && f.indexStatus !== '?');
  const unstagedFiles = statusFiles.filter(f => f.workTreeStatus !== ' ');

  function invalidateStatus() {
    void qc.invalidateQueries({ queryKey: ['stagingStatus', worktreePath] });
  }

  // ── Mutations ───────────────────────────────────────────────────────

  const stageOne = useMutation({
    mutationFn: (path: string) => stageFilesFn(worktreePath, [path]),
    onSuccess: invalidateStatus,
    onError: (err) => onToast?.(`Failed to stage: ${String(err)}`, 'error'),
  });

  const stageAll = useMutation({
    mutationFn: () => stageFilesFn(worktreePath, unstagedFiles.map(f => f.path)),
    onSuccess: invalidateStatus,
    onError: (err) => onToast?.(`Failed to stage all: ${String(err)}`, 'error'),
  });

  const unstageOne = useMutation({
    mutationFn: (path: string) => unstageFilesFn(worktreePath, [path]),
    onSuccess: invalidateStatus,
    onError: (err) => onToast?.(`Failed to unstage: ${String(err)}`, 'error'),
  });

  const unstageAll = useMutation({
    mutationFn: () => unstageFilesFn(worktreePath, stagedFiles.map(f => f.path)),
    onSuccess: invalidateStatus,
    onError: (err) => onToast?.(`Failed to unstage all: ${String(err)}`, 'error'),
  });

  const stageHunkMutation = useMutation({
    mutationFn: (args: { hunkIndex: number; lineIndices: number[] | null; expected: string }) =>
      stageHunkFn(worktreePath, diffFile!, args.hunkIndex, args.lineIndices, args.expected),
    onSuccess: () => {
      invalidateStatus();
      void loadDiff(diffFile, diffStaged);
    },
    onError: (err) => {
      onToast?.(`Failed to stage hunk: ${String(err)}`, 'error');
      void loadDiff(diffFile, diffStaged);
    },
  });

  const unstageHunkMutation = useMutation({
    mutationFn: (args: { hunkIndex: number; lineIndices: number[] | null; expected: string }) =>
      unstageHunkFn(worktreePath, diffFile!, args.hunkIndex, args.lineIndices, args.expected),
    onSuccess: () => {
      invalidateStatus();
      void loadDiff(diffFile, diffStaged);
    },
    onError: (err) => {
      onToast?.(`Failed to unstage hunk: ${String(err)}`, 'error');
      void loadDiff(diffFile, diffStaged);
    },
  });

  const commitMutation = useMutation({
    mutationFn: (message: string) => createCommitFn(worktreePath, message),
    onSuccess: () => {
      updateCommitMessage('');
      setCommitTouched(false);
      onToast?.('Committed!', 'success');
      invalidateStatus();
      onCommit();
    },
    onError: (err) => onToast?.(`Commit failed: ${String(err)}`, 'error'),
  });

  // ── Local UI state ──────────────────────────────────────────────────

  const [commitMessage, setCommitMessage] = useState(() => commitDrafts.get(worktreePath) ?? '');
  const [commitTouched, setCommitTouched] = useState(false);
  const [diffContent, setDiffContent] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [diffStaged, setDiffStaged] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  /** Per-hunk set of *deselected* add/del line indices (indices into that hunk's `lines` array). */
  const [deselectedLines, setDeselectedLines] = useState<Map<number, Set<number>>>(new Map());

  function updateCommitMessage(message: string) {
    if (message) commitDrafts.set(worktreePath, message);
    else commitDrafts.delete(worktreePath);
    setCommitMessage(message);
  }

  // Keep the open diff in step with the file: the status poll is also when an
  // edit made outside the panel is first noticed.
  useEffect(() => {
    if (!diffFile || diffLoading) return;
    let cancelled = false;
    getDiff(worktreePath, diffStaged, diffFile)
      .then(content => {
        if (cancelled || content === diffContent) return;
        setDiffContent(content);
        setDeselectedLines(new Map());
      })
      .catch(() => undefined); // The next poll tries again.
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusUpdatedAt]);

  const commitError = commitTouched ? validateCommitMessage(commitMessage) : null;

  async function runGenerateCommitMessage() {
    if (!generateCommitMessage) return;
    setConfirmOverwrite(false);
    setGenerating(true);
    try {
      const result = await generateCommitMessage(worktreePath);
      if (result.message) {
        updateCommitMessage(result.message);
        setCommitTouched(true);
      } else {
        onToast?.(result.error ?? 'Generator produced no output.', 'error');
      }
    } catch (err) {
      onToast?.(`Failed to generate message: ${String(err)}`, 'error');
    } finally {
      setGenerating(false);
    }
  }

  function handleGenerateClick() {
    if (commitMessage.trim()) {
      setConfirmOverwrite(true);
      return;
    }
    void runGenerateCommitMessage();
  }

  async function loadDiff(file: string | null, staged: boolean) {
    setDiffFile(file);
    setDiffStaged(staged);
    setDiffLoading(true);
    setDiffError(null);
    setDeselectedLines(new Map());
    try {
      const content = await getDiff(worktreePath, staged, file ?? undefined);
      setDiffContent(content);
    } catch (err) {
      onToast?.(`Failed to load diff: ${String(err)}`, 'error');
      setDiffContent('');
      setDiffError(String(err));
    } finally {
      setDiffLoading(false);
    }
  }

  function handleCommit() {
    setCommitTouched(true);
    if (validateCommitMessage(commitMessage)) return;
    if (stagedFiles.length === 0) {
      onToast?.('No staged changes to commit', 'error');
      return;
    }
    commitMutation.mutate(commitMessage);
  }

  // ─── Diff rendering ──────────────────────────────────────────────────────────

  function toggleLineSelection(hunkIndex: number, lineIdx: number) {
    setDeselectedLines(prev => {
      const next = new Map(prev);
      const set = new Set(next.get(hunkIndex) ?? []);
      if (set.has(lineIdx)) set.delete(lineIdx); else set.add(lineIdx);
      next.set(hunkIndex, set);
      return next;
    });
  }

  /** Renders the currently loaded diff as per-hunk sections with stage/unstage controls. */
  function renderDiffHunks(raw: string) {
    if (!raw.trim()) {
      return <span className="sg-diff-empty">No changes</span>;
    }
    const parsed = parseFileDiff(raw);
    if (!parsed || parsed.hunks.length === 0) {
      // Binary diffs, mode-only changes, and renames without content changes
      // have no hunks to stage — show the raw header lines rather than
      // claiming there's nothing here, which would hide a real diff.
      const lines = (parsed?.headerLines ?? raw.split('\n')).filter(Boolean);
      return lines.map((line, idx) => <div key={idx} className="sg-diff-meta">{line}</div>);
    }
    const lang = highlightLanguageForPath(diffFile);

    // Disabling only the specific hunk's own button lets a second click land
    // on a different hunk while the first mutation is still in flight —
    // React Query's `variables` only tracks the latest call, so the two
    // requests can race and leave the staged/unstaged panes out of sync with
    // their spinners. Disable every stage (or unstage) button while any
    // mutation of that kind is pending; the spinner still only shows on the
    // hunk actually being mutated.
    const anyStagePending = stageHunkMutation.isPending;
    const anyUnstagePending = unstageHunkMutation.isPending;

    return parsed.hunks.map((hunk, hunkIndex) => {
      const deselected = deselectedLines.get(hunkIndex) ?? new Set<number>();
      const selectableIdx: number[] = [];
      hunk.lines.forEach((l, idx) => { if (l.kind !== 'context') selectableIdx.push(idx); });
      const selectedIdx = selectableIdx.filter(idx => !deselected.has(idx));
      const isPartial = selectedIdx.length > 0 && selectedIdx.length < selectableIdx.length;
      const nothingSelected = selectedIdx.length === 0;

      const isThisStagePending = anyStagePending && stageHunkMutation.variables?.hunkIndex === hunkIndex;
      const isThisUnstagePending = anyUnstagePending && unstageHunkMutation.variables?.hunkIndex === hunkIndex;

      function runStage() {
        stageHunkMutation.mutate({ hunkIndex, lineIndices: isPartial ? selectedIdx : null, expected: hunkFingerprint(hunk) });
      }
      function runUnstage() {
        unstageHunkMutation.mutate({ hunkIndex, lineIndices: isPartial ? selectedIdx : null, expected: hunkFingerprint(hunk) });
      }

      return (
        <div key={hunkIndex} className="sg-diff-hunk-group group/hunk" data-testid="diff-hunk" data-hunk-index={hunkIndex}>
          <div className="sg-diff-hunk px-1.5">
            <span>{hunk.header}</span>
            <div className="flex items-center gap-1 opacity-0 group-hover/hunk:opacity-100 focus-within:opacity-100 transition-opacity">
              {diffStaged ? (
                <button
                  data-testid="unstage-hunk-btn"
                  data-hunk-index={hunkIndex}
                  className="sg-unstage-hunk-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-(--sg-surface) border border-(--sg-border) text-(--sg-text-dim) hover:bg-(--sg-surface-raised) hover:text-(--sg-text) disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  onClick={runUnstage}
                  disabled={anyUnstagePending || nothingSelected}
                  title={isPartial ? 'Unstage selected lines' : 'Unstage hunk'}
                >
                  {isThisUnstagePending ? <Spinner size="sm" /> : <Minus size={11} />}
                  {isPartial ? 'Unstage selected' : 'Unstage hunk'}
                </button>
              ) : (
                <button
                  data-testid="stage-hunk-btn"
                  data-hunk-index={hunkIndex}
                  className="sg-stage-hunk-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-(--sg-surface) border border-(--sg-border) text-(--sg-text-dim) hover:bg-(--sg-surface-raised) hover:text-(--sg-text) disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  onClick={runStage}
                  disabled={anyStagePending || nothingSelected}
                  title={isPartial ? 'Stage selected lines' : 'Stage hunk'}
                >
                  {isThisStagePending ? <Spinner size="sm" /> : <Plus size={11} />}
                  {isPartial ? 'Stage selected' : 'Stage hunk'}
                </button>
              )}
            </div>
          </div>
          {hunk.lines.map((line, idx) => {
            if (line.kind === 'context') {
              return (
                <div key={idx} className="sg-diff-ctx flex items-start gap-1">
                  <span className="inline-block w-[13px] shrink-0" />
                  <span style={{ whiteSpace: 'pre' }} dangerouslySetInnerHTML={{ __html: ` ${highlightCode(line.content, lang)}` }} />
                </div>
              );
            }
            const isAdd = line.kind === 'add';
            return (
              <div key={idx} className={`${isAdd ? 'sg-diff-add' : 'sg-diff-del'} flex items-start gap-1`}>
                <input
                  type="checkbox"
                  className="sg-diff-line-checkbox mt-[3px] shrink-0"
                  data-testid="diff-line-checkbox"
                  data-hunk-index={hunkIndex}
                  data-line-index={idx}
                  checked={!deselected.has(idx)}
                  onChange={() => toggleLineSelection(hunkIndex, idx)}
                  aria-label={`${isAdd ? 'Added' : 'Removed'} line in hunk ${hunkIndex + 1}: ${line.content}`}
                />
                <span style={{ whiteSpace: 'pre' }} dangerouslySetInnerHTML={{ __html: `${isAdd ? '+' : '-'}${highlightCode(line.content, lang)}` }} />
              </div>
            );
          })}
        </div>
      );
    });
  }

  // ─── Resize state ─────────────────────────────────────────────────────────

  const [leftWidth, setLeftWidth] = useState(260);
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);

  const [unstagedRatio, setUnstagedRatio] = useState(0.55);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const splitDraggingRef = useRef(false);
  const splitStartYRef = useRef(0);
  const splitStartRatioRef = useRef(unstagedRatio);

  function onDividerMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    draggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = leftWidth;
    const onMove = (ev: MouseEvent) => {
      if (!draggingRef.current) return;
      const next = Math.min(480, Math.max(180, startWidthRef.current + (ev.clientX - startXRef.current)));
      setLeftWidth(next);
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function onListSplitMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    const container = listContainerRef.current;
    if (!container) return;

    splitDraggingRef.current = true;
    splitStartYRef.current = e.clientY;
    splitStartRatioRef.current = unstagedRatio;

    const onMove = (ev: MouseEvent) => {
      if (!splitDraggingRef.current) return;
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const deltaRatio = (ev.clientY - splitStartYRef.current) / rect.height;
      const nextRatio = Math.min(0.8, Math.max(0.2, splitStartRatioRef.current + deltaRatio));
      setUnstagedRatio(nextRatio);
    };

    const onUp = () => {
      splitDraggingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  const iconBtn = 'inline-flex items-center justify-center p-[3px] bg-transparent border-none cursor-pointer text-(--sg-text-faint) rounded-[4px] transition-colors hover:text-(--sg-text) hover:bg-(--sg-surface-raised) disabled:opacity-40 disabled:cursor-not-allowed';
  const sectionHdr = 'flex items-center justify-between px-[10px] py-[5px] text-[11px] font-semibold text-(--sg-text-faint) uppercase tracking-[0.04em] shrink-0 border-b border-(--sg-border-subtle) bg-(--sg-surface)';
  const fileRow = (active: boolean) => `sg-file-row flex items-center gap-1.5 px-[10px] py-[3px] text-xs cursor-pointer transition-colors border-l-2 ${active ? 'bg-[color-mix(in_srgb,var(--sg-primary)_14%,transparent)] border-l-(--sg-primary)' : 'border-l-transparent hover:bg-(--sg-surface-raised)'}`;

  return (
    <div className="flex h-full overflow-hidden">
      {/* ── Left column: file lists + commit form ── */}
      <div className="shrink-0 flex flex-col overflow-hidden" style={{ width: leftWidth }}>
        {loading ? (
          <div className="flex items-center justify-center flex-1"><Spinner /></div>
        ) : (
          <>
            {/* Scrollable file lists */}
            <div ref={listContainerRef} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Unstaged files */}
              <div className="min-h-0 flex flex-col" style={{ flex: `${unstagedRatio} 1 0%` }}>
                <div className={sectionHdr}>
                  <span>Unstaged ({unstagedFiles.length})</span>
                  {unstagedFiles.length > 0 && (
                    <button className={iconBtn} onClick={() => stageAll.mutate()} title="Stage all" disabled={stageAll.isPending}>
                      {stageAll.isPending ? <Spinner size="sm" /> : <Plus size={12} />}
                    </button>
                  )}
                </div>
                <div className="overflow-y-auto flex-1 min-h-0">
                  {unstagedFiles.length === 0 && (
                    <p className="px-[10px] py-2 text-[11px] text-(--sg-text-faint) italic">No unstaged changes</p>
                  )}
                  {unstagedFiles.map(f => (
                    <div
                      key={f.path}
                      data-testid="staging-unstaged-file-row"
                      data-path={f.path}
                      className={fileRow(diffFile === f.path && !diffStaged)}
                      onClick={() => void loadDiff(f.path, false)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => { if (e.key === 'Enter') void loadDiff(f.path, false); }}
                    >
                      <StatusIcon status={f.workTreeStatus} />
                      <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{f.path}</span>
                      <button
                        className={iconBtn}
                        onClick={e => { e.stopPropagation(); stageOne.mutate(f.path); }}
                        disabled={stageOne.isPending && stageOne.variables === f.path}
                        title="Stage file"
                      >
                        {stageOne.isPending && stageOne.variables === f.path ? <Spinner size="sm" /> : <Plus size={12} />}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div
                className="h-1 shrink-0 cursor-row-resize bg-(--sg-border) hover:bg-(--sg-primary) active:bg-(--sg-primary) transition-colors"
                onMouseDown={onListSplitMouseDown}
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize unstaged and staged panels"
              />

              {/* Staged files */}
              <div className="min-h-0 flex flex-col border-t border-(--sg-border)" style={{ flex: `${1 - unstagedRatio} 1 0%` }}>
                <div className={sectionHdr}>
                  <span>Staged ({stagedFiles.length})</span>
                  {stagedFiles.length > 0 && (
                    <button className={iconBtn} onClick={() => unstageAll.mutate()} title="Unstage all" disabled={unstageAll.isPending}>
                      {unstageAll.isPending ? <Spinner size="sm" /> : <Minus size={12} />}
                    </button>
                  )}
                </div>
                <div className="overflow-y-auto flex-1 min-h-0">
                  {stagedFiles.length === 0 && (
                    <p className="px-[10px] py-2 text-[11px] text-(--sg-text-faint) italic">No staged changes</p>
                  )}
                  {stagedFiles.map(f => (
                    <div
                      key={f.path}
                      data-testid="staging-staged-file-row"
                      data-path={f.path}
                      className={fileRow(diffFile === f.path && diffStaged)}
                      onClick={() => void loadDiff(f.path, true)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => { if (e.key === 'Enter') void loadDiff(f.path, true); }}
                    >
                      <span className="sg-file-status--staged inline-flex shrink-0" data-status={f.indexStatus}>
                        <StatusIcon status={f.indexStatus} />
                      </span>
                      <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{f.path}</span>
                      <button
                        className={iconBtn}
                        onClick={e => { e.stopPropagation(); unstageOne.mutate(f.path); }}
                        disabled={unstageOne.isPending && unstageOne.variables === f.path}
                        title="Unstage file"
                      >
                        {unstageOne.isPending && unstageOne.variables === f.path ? <Spinner size="sm" /> : <Minus size={12} />}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Commit area */}
            <section
              className="px-3 py-2 flex flex-col gap-1.5 border-t border-(--sg-border) shrink-0"
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleCommit();
                }
              }}
            >
              <div className="relative">
                <textarea
                  className={`sg-commit-input w-full resize-none bg-(--sg-input-bg) border rounded px-2 py-1.5 pr-7 text-xs text-(--sg-text) placeholder:text-(--sg-text-faint) outline-none focus:border-(--sg-input-focus) ${commitError ? 'border-(--sg-danger) focus:border-(--sg-danger)' : 'border-(--sg-input-border)'}`}
                  placeholder="Commit message"
                  value={commitMessage}
                  onChange={e => { updateCommitMessage(e.target.value); setCommitTouched(true); }}
                  rows={3}
                />
                {generateCommitMessage && (
                  <button
                    data-testid="btn-generate-commit-message"
                    className="absolute right-1.5 top-1.5 inline-flex items-center justify-center p-[3px] bg-transparent border-none cursor-pointer text-(--sg-text-faint) rounded-[4px] transition-colors hover:text-(--sg-primary) hover:bg-(--sg-surface-raised) disabled:opacity-40 disabled:cursor-not-allowed"
                    onClick={handleGenerateClick}
                    disabled={generating || stagedFiles.length === 0}
                    title={stagedFiles.length === 0 ? 'Stage changes to generate a message' : 'Generate commit message from staged diff'}
                  >
                    {generating ? <Spinner size="sm" /> : <Sparkles size={13} />}
                  </button>
                )}
              </div>
              {commitError && <p className="text-[10px] text-(--sg-danger) mt-0.5 m-0">{commitError}</p>}
              <button
                className="sg-btn--primary mt-1 flex w-full items-center justify-center gap-2 rounded bg-(--sg-primary) px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-(--sg-primary-hover) disabled:cursor-not-allowed disabled:opacity-40 border-none cursor-pointer transition-colors"
                onClick={() => handleCommit()}
                disabled={commitMutation.isPending || stagedFiles.length === 0}
                title={stagedFiles.length === 0 ? 'Stage changes first' : `Commit staged changes (${/mac/i.test(navigator.platform) ? '⌘↵' : 'Ctrl+Enter'})`}
              >
                {commitMutation.isPending ? <><Spinner size="sm" /> Committing…</> : `Commit${stagedFiles.length > 0 ? ` (${stagedFiles.length} file${stagedFiles.length !== 1 ? 's' : ''})` : ''}`}
              </button>
              <p className="text-center text-[9px] text-(--sg-text-faint) m-0">{/mac/i.test(navigator.platform) ? '⌘↵' : 'Ctrl+Enter'} to commit</p>
            </section>

            <StashPanel
              worktreePath={worktreePath}
              hasChangesToStash={statusFiles.length > 0}
              listStashes={listStashes}
              createStash={createStash}
              applyStash={applyStash}
              popStash={popStash}
              dropStash={dropStash}
              onToast={onToast}
              onChanged={invalidateStatus}
              refreshSignal={refreshSignal}
            />
          </>
        )}
      </div>

      {/* ── Drag handle ── */}
      <div
        className="w-1 shrink-0 cursor-col-resize hover:bg-(--sg-primary) active:bg-(--sg-primary) transition-colors bg-(--sg-border) z-10"
        onMouseDown={onDividerMouseDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
      />

      {/* ── Right column: diff viewer ── */}
      <div className="flex-1 overflow-auto bg-(--sg-surface) min-w-0">
        {diffLoading ? (
          <div className="flex items-center justify-center h-full"><Spinner /></div>
        ) : diffError && diffFile ? (
          <div className="flex flex-col items-center justify-center h-full text-xs text-(--sg-danger) gap-1 px-6 text-center">
            <span>Failed to load diff for selected file.</span>
            <span className="text-(--sg-text-faint)">{diffFile}</span>
          </div>
        ) : diffFile && !diffContent.trim() ? (
          <div className="flex flex-col items-center justify-center h-full text-xs text-(--sg-text-faint) gap-1 px-6 text-center">
            <span>No diff content for selected file.</span>
            <span className="text-[11px] font-(family-name:--sg-font-code)">{diffFile}</span>
          </div>
        ) : diffContent ? (
          <div className="sg-diff">
            {renderDiffHunks(diffContent)}
          </div>
        ) : (
          <div className="flex items-center justify-center h-full text-xs text-(--sg-text-faint)">
            Select a file to view its diff
          </div>
        )}
      </div>

      {confirmOverwrite && (
        <ConfirmDialog
          title="Replace commit message?"
          message="The commit message box already has text. Generating a new message will replace it."
          confirmLabel="Replace"
          onConfirm={() => void runGenerateCommitMessage()}
          onCancel={() => setConfirmOverwrite(false)}
        />
      )}
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function StatusIcon({ status }: { status: string }) {
  const color = fileStatusColor(status);
  if (status === '?' || status === 'A') return <FilePlus size={12} style={{ color }} className="shrink-0" />;
  if (status === 'M' || status === 'U') return <Pencil size={12} style={{ color }} className="shrink-0" />;
  if (status === 'D') return <FileMinus size={12} style={{ color }} className="shrink-0" />;
  if (status === 'R') return <FileText size={12} style={{ color }} className="shrink-0" />;
  return <File size={12} style={{ color: 'var(--sg-text-faint)' }} className="shrink-0" />;
}

function fileStatusColor(status: string): string {
  const map: Record<string, string> = {
    M: 'var(--sg-warning)',
    A: 'var(--sg-accent)',
    D: 'var(--sg-danger)',
    R: 'var(--sg-primary)',
    U: 'var(--sg-warning)',
  };
  return map[status] ?? 'var(--sg-text-faint)';
}
