// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgentRoster } from '@sproutgit/types';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { getSetting: vi.fn(), setSetting: vi.fn(), getAgentRoster: vi.fn(), testCommitMessageGenerator: vi.fn() },
}));
vi.mock('../../api.js', () => ({ api: apiMock }));

import { CommitMessageGeneratorSection } from '../CommitMessageGeneratorSection.js';

const ROSTER: AgentRoster = {
  agents: [
    { id: 'a', name: 'Claude Code', command: 'claude', args: [], env: {}, mode: 'integrated', acp: true },
    { id: 'b', name: 'Gemini CLI', command: 'gemini', args: [], env: {}, mode: 'integrated', acp: true },
    { id: 'c', name: 'Aider', command: 'aider', args: [], env: {}, mode: 'terminal', acp: false },
  ],
  defaultAgentId: 'a',
};

beforeEach(() => {
  apiMock.getAgentRoster.mockResolvedValue(ROSTER);
  apiMock.getSetting.mockResolvedValue(null);
  apiMock.setSetting.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openEditor() {
  const user = userEvent.setup();
  render(<CommitMessageGeneratorSection onToast={vi.fn()} roster={ROSTER} />);
  await user.click(await screen.findByTestId('commitmsg-row-btn-edit'));
  return user;
}

describe('CommitMessageGeneratorSection', () => {
  it('follows the default agent out of the box, and offers only agents that speak ACP', async () => {
    await openEditor();
    expect(screen.getByText('Default agent (Claude Code)')).toBeTruthy();
    expect(screen.getByTestId('commitmsg-row-preset-b')).toBeTruthy();
    expect(screen.queryByTestId('commitmsg-row-preset-c')).toBeNull();
    expect(screen.queryByTestId('commitmsg-row-input-custom')).toBeNull();
  });

  it('saves the chosen agent', async () => {
    const user = await openEditor();
    await user.click(screen.getByTestId('commitmsg-row-preset-b'));
    expect(apiMock.setSetting).toHaveBeenCalledWith('commitMessageGenerator', '{"kind":"agent","agentId":"b"}');
  });

  it('saves a custom command only once it has been entered', async () => {
    const user = await openEditor();
    await user.click(screen.getByTestId('commitmsg-row-preset-custom'));
    expect(apiMock.setSetting).not.toHaveBeenCalled();
    await user.type(screen.getByTestId('commitmsg-row-input-custom'), 'my-script');
    await user.click(screen.getByTestId('commitmsg-row-btn-save'));
    expect(apiMock.setSetting).toHaveBeenCalledWith('commitMessageGenerator', '{"kind":"command","command":"my-script","args":[]}');
  });
});
