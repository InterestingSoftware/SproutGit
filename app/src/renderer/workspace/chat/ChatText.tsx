import type { ReactNode } from 'react';

/** Inline `code` and **bold**; everything else stays as typed. */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((piece, i) => {
    if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) {
      return <code key={i} className="rounded bg-(--sg-surface-raised) px-1 py-0.5 font-mono text-[0.9em]">{piece.slice(1, -1)}</code>;
    }
    if (piece.length > 4 && piece.startsWith('**') && piece.endsWith('**')) return <strong key={i}>{piece.slice(2, -2)}</strong>;
    return piece;
  });
}

/** Agent prose, with the Markdown that reads worst as plain text (code blocks, inline code, bold) rendered. */
export function ChatText({ text }: { text: string }) {
  // Odd pieces are the bodies of fenced blocks. A block still streaming in has no closing fence yet.
  const pieces = text.trim().split(/^```[^\n]*\n([\s\S]*?)(?:^```[ \t]*$|$(?![\s\S]))/m);
  return (
    <div className="max-w-[600px] space-y-2 text-[13px] leading-relaxed text-(--sg-text)">
      {pieces.map((piece, i) => {
        if (i % 2 === 1) {
          return (
            <pre key={i} className="m-0 overflow-x-auto rounded-md border border-(--sg-border) bg-(--sg-surface) px-3 py-2 font-mono text-[11px]">
              {piece.replace(/\n$/, '')}
            </pre>
          );
        }
        return piece.trim() ? <p key={i} className="m-0 whitespace-pre-wrap wrap-anywhere">{inline(piece.trim())}</p> : null;
      })}
    </div>
  );
}
