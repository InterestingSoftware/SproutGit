// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AcpAdapterStatus, AcpAdapterUpdateCheck, AgentInvocationMode, AgentRoster } from '@sproutgit/types';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAgentRoster: vi.fn(),
    saveAgentRoster: vi.fn(),
    getAcpAdapterStatus: vi.fn(),
    checkAcpAdapterUpdate: vi.fn(),
    installAcpAdapter: vi.fn(),
    onAcpAdapterInstallProgress: vi.fn(() => () => undefined),
  },
}));
vi.mock('../../api.js', () => ({ api: apiMock }));

import { AgentsSection } from '../AgentsSection.js';

function roster(mode: AgentInvocationMode): AgentRoster {
  return { agents: [{ id: 'a', name: 'Claude Code', command: 'claude', args: [], env: {}, mode, acp: true }], defaultAgentId: 'a' };
}

const missingAdapter: AcpAdapterStatus = {
  npmPackage: '@agentclientprotocol/claude-agent-acp',
  label: 'Claude Code',
  bin: 'claude-agent-acp',
  installed: false,
  installedVersion: null,
  approxSizeMb: 220,
  npmAvailable: true,
};

const installedAdapter: AcpAdapterStatus = { ...missingAdapter, installed: true, installedVersion: '0.119.0' };

function updateCheck(latestVersion: string | null): AcpAdapterUpdateCheck {
  return {
    npmPackage: missingAdapter.npmPackage,
    label: missingAdapter.label,
    installedVersion: '0.119.0',
    latestVersion,
    updateAvailable: latestVersion === '0.119.2',
  };
}

describe('AgentsSection ACP adapter', () => {
  beforeEach(() => {
    apiMock.installAcpAdapter.mockResolvedValue(undefined);
    apiMock.getAcpAdapterStatus.mockResolvedValue(missingAdapter);
    apiMock.checkAcpAdapterUpdate.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // Terminal-mode agents need it too: "New from idea" and commit messages run over ACP in either mode.
  it.each(['integrated', 'terminal'] as const)('offers to install a missing adapter without opening the editor (%s mode)', async mode => {
    apiMock.getAgentRoster.mockResolvedValue(roster(mode));
    render(<AgentsSection onToast={vi.fn()} />);

    await userEvent.click(await screen.findByTestId('agent-row-btn-install-acp-adapter'));
    expect(apiMock.installAcpAdapter).toHaveBeenCalledWith('@agentclientprotocol/claude-agent-acp');
  });

  it('only mentions an installed adapter in the editor', async () => {
    apiMock.getAcpAdapterStatus.mockResolvedValue(installedAdapter);
    apiMock.getAgentRoster.mockResolvedValue(roster('integrated'));
    render(<AgentsSection onToast={vi.fn()} />);

    await waitFor(() => expect(apiMock.getAcpAdapterStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('agent-row-acp-adapter-row')).toBeNull();
    await userEvent.click(screen.getByTestId('agent-row-btn-edit'));
    expect(await screen.findByTestId('agent-row-acp-adapter-row')).toBeTruthy();
  });

  it('offers a newer version from npm without opening the editor, and installs it', async () => {
    apiMock.getAcpAdapterStatus.mockResolvedValue(installedAdapter);
    apiMock.checkAcpAdapterUpdate.mockResolvedValue(updateCheck('0.119.2'));
    apiMock.getAgentRoster.mockResolvedValue(roster('integrated'));
    render(<AgentsSection onToast={vi.fn()} />);

    const offer = await screen.findByTestId('agent-row-acp-adapter-update');
    expect(offer.textContent).toBe('Claude Code adapter 0.119.2 is available. You have 0.119.0.');
    const button = screen.getByTestId('agent-row-btn-install-acp-adapter');
    expect(button.textContent).toBe('Update');
    await userEvent.click(button);
    expect(apiMock.installAcpAdapter).toHaveBeenCalledWith('@agentclientprotocol/claude-agent-acp');
  });

  it.each([
    ['0.119.0', 'Up to date.'],
    [null, "Couldn't check npm for updates."],
  ])('says so in the editor when there is no update to offer (latest: %s)', async (latest, label) => {
    apiMock.getAcpAdapterStatus.mockResolvedValue(installedAdapter);
    apiMock.checkAcpAdapterUpdate.mockResolvedValue(updateCheck(latest));
    apiMock.getAgentRoster.mockResolvedValue(roster('integrated'));
    render(<AgentsSection onToast={vi.fn()} />);

    await userEvent.click(await screen.findByTestId('agent-row-btn-edit'));
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByTestId('agent-row-btn-install-acp-adapter')).toBeNull();

    await userEvent.click(screen.getByTestId('agent-row-btn-check-acp-adapter'));
    expect(apiMock.checkAcpAdapterUpdate).toHaveBeenLastCalledWith('a', true);
  });
});

describe('AgentsSection roster', () => {
  beforeEach(() => {
    apiMock.saveAgentRoster.mockResolvedValue(undefined);
    apiMock.getAcpAdapterStatus.mockResolvedValue(null);
    apiMock.checkAcpAdapterUpdate.mockResolvedValue(null);
    apiMock.getAgentRoster.mockResolvedValue(roster('integrated'));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('numbers another copy of the same agent', async () => {
    const onToast = vi.fn();
    render(<AgentsSection onToast={onToast} />);
    await userEvent.click(await screen.findByTestId('btn-add-preset-claude-code'));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Claude Code 2 added', 'success'));
    const saved = apiMock.saveAgentRoster.mock.calls[0]![0] as AgentRoster;
    expect(saved.agents.map(a => a.name)).toEqual(['Claude Code', 'Claude Code 2']);
  });

  it('says which arguments Chat leaves out', async () => {
    render(<AgentsSection onToast={vi.fn()} />);
    await userEvent.click(await screen.findByTestId('agent-row-btn-edit'));
    await userEvent.type(screen.getByTestId('agent-row-input-custom'), ' --model opus');
    expect(screen.queryByTestId('agent-row-ignored-args')).toBeNull();
    await userEvent.type(screen.getByTestId('agent-row-input-custom'), ' --continue');
    expect(screen.getByTestId('agent-row-ignored-args').textContent).toBe('Only used in a terminal, not in Chat: --continue');
  });
});
