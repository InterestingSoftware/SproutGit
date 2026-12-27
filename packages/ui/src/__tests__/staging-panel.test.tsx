import { describe, it, expect, afterEach, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { hunkFingerprint, parseFileDiff } from '@sproutgit/types';
import { StagingPanel } from '../components/StagingPanel.js';

const DIFF = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n';

afterEach(() => { cleanup(); });

function renderPanel(worktreePath: string, overrides: Partial<ComponentProps<typeof StagingPanel>> = {}) {
  const file = { path: 'a.txt', originalPath: null, staged: true, status: 'M', indexStatus: 'M', workTreeStatus: 'M', conflicted: false };
  const nothing = () => Promise.resolve();
  const client = new QueryClient();
  const panel = (path: string) => (
    <QueryClientProvider client={client}>
      <StagingPanel
        key={path}
        worktreePath={path}
        branch="main"
        getStatus={() => Promise.resolve({ worktreePath: path, files: [file] })}
        stageFiles={nothing}
        unstageFiles={nothing}
        stageHunk={nothing}
        unstageHunk={nothing}
        createCommit={nothing}
        getDiff={() => Promise.resolve(DIFF)}
        onCommit={() => undefined}
        onClose={() => undefined}
        listStashes={() => Promise.resolve({ worktreePath: path, stashes: [] })}
        createStash={nothing}
        applyStash={nothing}
        popStash={nothing}
        dropStash={nothing}
        {...overrides}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(panel(worktreePath));
  return { show: (path: string) => rerender(panel(path)) };
}

function messageBox(): Promise<HTMLTextAreaElement> {
  return screen.findByPlaceholderText<HTMLTextAreaElement>('Commit message');
}

describe('StagingPanel', () => {
  it('only limits the length of the first line of a commit message', async () => {
    const user = userEvent.setup();
    renderPanel('/wt/limits');
    await user.click(await messageBox());
    await user.paste(`Short subject\n\n${'long body '.repeat(20)}`);
    expect(screen.queryByText(/72 characters/)).toBeNull();
    await user.clear(await messageBox());
    await user.paste('x'.repeat(73));
    expect(screen.getByText(/72 characters/)).toBeTruthy();
  });

  it('keeps a separate unsent message for each worktree', async () => {
    const user = userEvent.setup();
    const { show } = renderPanel('/wt/a');
    await user.type(await messageBox(), 'for a');
    show('/wt/b');
    expect((await messageBox()).value).toBe('');
    show('/wt/a');
    expect((await messageBox()).value).toBe('for a');
  });

  it('says which hunk was on screen when staging it', async () => {
    const user = userEvent.setup();
    const stageHunk = vi.fn(() => Promise.resolve());
    renderPanel('/wt/hunks', { stageHunk });
    await user.click(await screen.findByTestId('staging-unstaged-file-row'));
    await user.click(await screen.findByTestId('stage-hunk-btn'));
    expect(stageHunk).toHaveBeenCalledWith('/wt/hunks', 'a.txt', 0, null, hunkFingerprint(parseFileDiff(DIFF)!.hunks[0]!));
  });
});
