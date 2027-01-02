import { api } from '../../api.js';
import { useEffect, useState } from 'react';
import { DialogWindow, Spinner } from '@sproutgit/ui';
import type { WorktreeInfo, WorkspaceHook } from '@sproutgit/types';
import { secondaryBtn } from './dialog-classes.js';

type Props = {
  target: WorktreeInfo | null;
  workspacePath: string;
  activeWorktreePath: string | null;
  onClose: () => void;
  onToast: (msg: string, variant: 'success' | 'error') => void;
};

export function RunHookDialog({ target, workspacePath, activeWorktreePath, onClose, onToast }: Props) {
  const [hooks, setHooks] = useState<WorkspaceHook[]>([]);
  const [loading, setLoading] = useState(false);
  const [runningHookId, setRunningHookId] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setRunningHookId(null);
    setLoading(true);
    void api.listHooks(workspacePath, target.path)
      // Untrusted repo hooks are listed elsewhere (Workspace Hooks) for
      // visibility, but never offered here — running one would just
      // silently no-op since the main process re-checks trust anyway.
      .then(({ hooks: all }) => setHooks(all.filter(h => h.enabled && h.trusted)))
      .catch((err: unknown) => { onToast(`Failed to load hooks: ${String(err)}`, 'error'); onClose(); })
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  async function doRunHook(hook: WorkspaceHook) {
    if (!target) return;
    setRunningHookId(hook.id);
    try {
      await api.runHook({
        workspacePath,
        hookId: hook.id,
        worktreePath: target.path,
        trigger: hook.trigger,
        initiatingWorktreePath: activeWorktreePath,
      });
      onToast(`Ran hook: ${hook.name}`, 'success');
    } catch (err) {
      onToast(`Hook failed: ${String(err)}`, 'error');
    } finally {
      setRunningHookId(null);
      onClose();
    }
  }

  const label = target?.branch ?? target?.path.split('/').pop() ?? '';

  if (!target) return null;

  return (
    <DialogWindow title="Run Hook" width={420} onClose={onClose}>
      <div className="p-5 flex flex-col gap-3">
        <h2 className="text-[14px] font-semibold m-0 text-(--sg-text)">
          Run Hook on <span className="text-(--sg-primary)">{label}</span>
        </h2>
        {loading ? (
          <div className="flex items-center justify-center py-4"><Spinner /></div>
        ) : hooks.length === 0 ? (
          <p className="text-xs text-(--sg-text-dim) m-0">No enabled hooks found.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {hooks.map(hook => (
              <button
                key={hook.id}
                className={`${secondaryBtn} w-full justify-between`}
                disabled={!!runningHookId}
                onClick={() => void doRunHook(hook)}
              >
                <span className="truncate">{hook.name}</span>
                <span className="text-(--sg-text-faint) text-[10px] shrink-0 ml-2">{hook.trigger}</span>
                {runningHookId === hook.id && <Spinner size="sm" />}
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-end pt-1">
          <button className={secondaryBtn} onClick={onClose} disabled={!!runningHookId}>Close</button>
        </div>
      </div>
    </DialogWindow>
  );
}
