import { Spinner, escapeHtml, highlightCode, highlightLanguageForPath, linkifyIssueRefs } from '@sproutgit/ui';
import type { CommitEntry, DiffFileEntry, IssueTrackerPattern } from '@sproutgit/types';
import { X } from 'lucide-react';

type Props = {
  commit: CommitEntry;
  files: DiffFileEntry[];
  loading: boolean;
  selectedFile: DiffFileEntry | null;
  diffContent: string;
  diffLoading: boolean;
  onSelectFile: (f: DiffFileEntry) => void;
  onClose: () => void;
  issueTrackerPatterns?: IssueTrackerPattern[];
};

const iconBtn = 'inline-flex items-center justify-center p-[3px] bg-transparent border-none cursor-pointer text-(--sg-text-faint) rounded-[4px] transition-colors hover:text-(--sg-text) hover:bg-(--sg-surface-raised)';

function renderDiffHtml(raw: string, filePath: string | null): string {
  if (!raw.trim()) return '<span class="sg-diff-empty">No changes</span>';
  const lang = highlightLanguageForPath(filePath);
  return raw.split('\n').map(line => {
    if (line.startsWith('+') && !line.startsWith('+++')) return `<div class="sg-diff-add">+${highlightCode(line.slice(1), lang)}</div>`;
    if (line.startsWith('-') && !line.startsWith('---')) return `<div class="sg-diff-del">-${highlightCode(line.slice(1), lang)}</div>`;
    if (line.startsWith('@@')) return `<div class="sg-diff-hunk">${escapeHtml(line)}</div>`;
    if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')) {
      return `<div class="sg-diff-meta">${escapeHtml(line)}</div>`;
    }
    if (line.startsWith(' ')) {
      return `<div class="sg-diff-ctx"> ${highlightCode(line.slice(1), lang)}</div>`;
    }
    return `<div class="sg-diff-ctx">${highlightCode(line, lang)}</div>`;
  }).join('');
}

export function CommitDiffPanel({ commit, files, loading, selectedFile, diffContent, diffLoading, onSelectFile, onClose, issueTrackerPatterns = [] }: Props) {
  return (
    <div className="border-t border-(--sg-border) flex flex-col max-h-[320px] shrink-0 bg-(--sg-surface)">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-(--sg-border-subtle) min-h-8 shrink-0">
        <span className="font-(family-name:--sg-font-code) text-[11px] text-(--sg-primary) shrink-0">{commit.shortHash}</span>
        <span
          className="text-xs font-medium text-(--sg-text) overflow-hidden text-ellipsis whitespace-nowrap flex-1 min-w-0"
          onClick={e => {
            if (e.target instanceof HTMLAnchorElement) {
              e.preventDefault();
              window.api.openUrl(e.target.href).catch(() => undefined);
            }
          }}
          dangerouslySetInnerHTML={{ __html: linkifyIssueRefs(commit.subject, issueTrackerPatterns) }}
        />
        <span className="text-[11px] text-(--sg-text-dim) shrink-0">{commit.authorName}</span>
        <button className={iconBtn} style={{ marginLeft: 'auto' }} onClick={onClose} title="Close diff">
          <X size={13} />
        </button>
      </div>
      <div className="flex flex-1 overflow-hidden">
        {loading ? (
          <div className="p-4"><Spinner /></div>
        ) : (
          <>
            <div className="w-[220px] shrink-0 overflow-y-auto border-r border-(--sg-border-subtle) flex flex-col">
              {files.map(f => (
                <button
                  key={f.path}
                  data-testid="commit-diff-file-row"
                  data-path={f.path}
                  className={`flex items-center gap-1.5 px-[10px] py-1 bg-transparent border-none cursor-pointer text-left text-[11px] min-w-0 transition-colors ${selectedFile?.path === f.path ? 'bg-(--sg-surface-raised) text-(--sg-text)' : 'text-(--sg-text-dim) hover:bg-(--sg-surface-raised) hover:text-(--sg-text)'}`}
                  onClick={() => onSelectFile(f)}
                  title={f.path}
                >
                  <span className="font-(family-name:--sg-font-code) text-[11px] shrink-0 w-[14px]" data-status={f.status}>{f.status}</span>
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap flex-1">{f.path}</span>
                </button>
              ))}
              {files.length === 0 && (
                <span className="px-3 py-2 text-xs text-(--sg-text-dim)">No file changes</span>
              )}
            </div>
            {selectedFile && (
              <div className="flex-1 overflow-auto">
                {diffLoading ? (
                  <div className="p-4"><Spinner /></div>
                ) : (
                  <pre className="sg-diff" dangerouslySetInnerHTML={{ __html: renderDiffHtml(diffContent, selectedFile.path) }} />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
