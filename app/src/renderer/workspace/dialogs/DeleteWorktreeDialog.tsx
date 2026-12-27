import { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Spinner } from '@sproutgit/ui';
import type { WorktreeHealth, WorktreeInfo } from '@sproutgit/types';
import { secondaryBtn } from './dialog-classes.js';

type Props = {
  target: WorktreeInfo | null;
  /** Files with uncommitted changes in `target`. */
  changeCount: number;
  health: WorktreeHealth | null;
  loading: boolean;
  onConfirm: (wt: WorktreeInfo) => void;
  onCancel: () => void;
};

const dangerBtn = 'inline-flex items-center gap-[5px] px-3 py-[5px] rounded-[6px] border-none cursor-pointer text-xs font-medium transition-colors whitespace-nowrap bg-red-500 text-white hover:bg-red-600 disabled:opacity-50 disabled:cursor-not-allowed';

export function DeleteWorktreeDialog({ target, changeCount, health, loading, onConfirm, onCancel }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (target) {
      dialog.showModal();
    } else {
      dialog.close();
    }
  }, [target]);

  if (!target) return <dialog ref={dialogRef} />;

  // The branch goes with the worktree, unless it's persistent or an external tool owns it.
  const deletesBranch = !!target.branch && !target.isExternal && !target.isPersistent;
  const unpushed = deletesBranch ? (health?.ahead ?? 0) : 0;
  const label = target.branch ?? target.path.split('/').pop() ?? target.path;

  return (
    <dialog ref={dialogRef} onClose={onCancel} className="rounded-xl shadow-xl">
      <div className="bg-(--sg-surface) border border-(--sg-border) rounded-xl p-6 min-w-[340px] max-w-[480px] flex flex-col gap-4">
        <h2 className="text-[15px] font-semibold m-0 text-(--sg-text)">Remove Worktree</h2>
        <p className="text-xs text-(--sg-text-dim) m-0">
          Remove worktree <strong>"{label}"</strong>? This deletes its folder{deletesBranch ? <> and the branch <strong>"{target.branch}"</strong></> : null}.
        </p>
        {(changeCount > 0 || unpushed > 0) && (
          <ul className="m-0 flex list-none flex-col gap-1.5 rounded-lg border border-(--sg-warning)/40 bg-(--sg-warning)/10 px-3 py-2 text-xs text-(--sg-text)" data-testid="delete-worktree-warnings">
            {changeCount > 0 && (
              <li className="flex gap-1.5">
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-(--sg-warning)" />
                {changeCount === 1 ? '1 file has uncommitted changes that' : `${changeCount} files have uncommitted changes that`} will be lost for good.
              </li>
            )}
            {unpushed > 0 && (
              <li className="flex gap-1.5">
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-(--sg-warning)" />
                {unpushed === 1 ? '1 commit isn\'t' : `${unpushed} commits aren't`} on {health?.compareRef ?? 'the remote'} yet.
              </li>
            )}
          </ul>
        )}
        {deletesBranch && (
          <p className="text-xs text-(--sg-text-dim) m-0">
            You can undo this straight afterwards, which brings back the branch and its commits but not uncommitted changes.
          </p>
        )}
        {target.isPersistent && !target.isExternal && (
          <p className="text-xs text-(--sg-text-dim) m-0" data-testid="delete-worktree-keeps-branch">
            The branch <strong>"{target.branch}"</strong> is persistent, so it and its commits are kept.
          </p>
        )}
        {target.isExternal && (
          <p className="text-xs text-(--sg-warning) m-0">
            This worktree was created by an external tool
            {target.branch ? <>, so its branch <strong>"{target.branch}"</strong> will not be deleted.</> : '.'}
          </p>
        )}
        <div className="flex gap-2 justify-end">
          <button className={secondaryBtn} onClick={onCancel} disabled={loading}>Cancel</button>
          <button className={dangerBtn} onClick={() => onConfirm(target)} disabled={loading} data-testid="btn-confirm-delete-worktree">
            {loading ? <Spinner size="sm" /> : 'Remove'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
