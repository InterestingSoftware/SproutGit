import type { ChatToolDiff } from '@sproutgit/types';

/** Above this many cell comparisons, the changed region is shown as fully replaced instead of diffed line by line. */
const MAX_CELLS = 1_000_000;

function toLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Changed lines between `a` and `b`, prefixed with `-` or `+`, from a longest-common-subsequence table. */
function changedLines(a: string[], b: string[]): string[] {
  if (a.length * b.length > MAX_CELLS) return [...a.map(l => `-${l}`), ...b.map(l => `+${l}`)];
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] = a[i] === b[j]
        ? lcs[(i + 1) * width + j + 1]! + 1
        : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j >= b.length || (i < a.length && lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!)) out.push(`-${a[i++]}`);
    else out.push(`+${b[j++]}`);
  }
  return out;
}

/** Summarizes an ACP `diff` content block for the chat transcript. */
export function diffLines(path: string, oldText: string | null | undefined, newText: string): ChatToolDiff {
  const a = toLines(oldText ?? '');
  const b = toLines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const lines = changedLines(a.slice(start, a.length - end), b.slice(start, b.length - end));
  const added = lines.filter(l => l.startsWith('+')).length;
  return { path, created: oldText === null || oldText === undefined, added, removed: lines.length - added, text: lines.join('\n') };
}
