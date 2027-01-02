import { type ReactNode } from 'react';
import { DialogWindow } from './DialogWindow.js';
import { Spinner } from './Spinner.js';

type Props = {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  loading?: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
};

/** Modal confirmation dialog, in its own window. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  loading = false,
  danger = false,
  onConfirm,
  onCancel,
  children,
}: Props) {
  const primaryBtn = 'inline-flex items-center gap-[5px] px-3 py-[5px] rounded-[6px] border-none cursor-pointer text-xs font-medium transition-colors whitespace-nowrap bg-(--sg-primary) text-white hover:bg-(--sg-primary-hover) disabled:opacity-50 disabled:cursor-not-allowed';
  const dangerBtn = 'inline-flex items-center gap-[5px] px-3 py-[5px] rounded-[6px] border-none cursor-pointer text-xs font-medium transition-colors whitespace-nowrap bg-(--sg-danger) text-white hover:opacity-85 disabled:opacity-50 disabled:cursor-not-allowed';
  const secondaryBtn = 'inline-flex items-center gap-[5px] px-3 py-[5px] rounded-[6px] cursor-pointer text-xs font-medium transition-colors whitespace-nowrap bg-transparent border border-(--sg-border) text-(--sg-text-dim) hover:bg-(--sg-surface-raised) disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <DialogWindow title={title} width={420} onClose={onCancel} data-testid="confirm-dialog">
      <div className="p-6">
        <h2 className="text-[15px] font-semibold m-0 mb-[10px] text-(--sg-text)">{title}</h2>
        {message && <p className="text-[13px] text-(--sg-text-dim) m-0 mb-4">{message}</p>}
        {children}
        <div className="flex gap-2 justify-end mt-5">
          <button className={secondaryBtn} onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </button>
          <button
            className={danger ? dangerBtn : primaryBtn}
            onClick={onConfirm}
            disabled={loading}
          >
            {loading ? <Spinner size="sm" /> : confirmLabel}
          </button>
        </div>
      </div>
    </DialogWindow>
  );
}
