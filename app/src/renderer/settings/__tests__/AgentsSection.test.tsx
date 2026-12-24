// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AcpAdapterStatus, AgentInvocationMode, AgentRoster } from '@sproutgit/types';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAgentRoster: vi.fn(),
    getAcpAdapterStatus: vi.fn(),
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
  approxSizeMb: 220,
  npmAvailable: true,
};

describe('AgentsSection ACP adapter', () => {
  beforeEach(() => {
    apiMock.installAcpAdapter.mockResolvedValue(undefined);
    apiMock.getAcpAdapterStatus.mockResolvedValue(missingAdapter);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('offers to install a missing adapter without opening the editor', async () => {
    apiMock.getAgentRoster.mockResolvedValue(roster('integrated'));
    render(<AgentsSection onToast={vi.fn()} />);

    await userEvent.click(await screen.findByTestId('agent-row-btn-install-acp-adapter'));
    expect(apiMock.installAcpAdapter).toHaveBeenCalledWith('@agentclientprotocol/claude-agent-acp');
  });

  it('does not mention the adapter for a Terminal-mode agent until it is edited', async () => {
    apiMock.getAgentRoster.mockResolvedValue(roster('terminal'));
    render(<AgentsSection onToast={vi.fn()} />);

    await waitFor(() => expect(apiMock.getAcpAdapterStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('agent-row-acp-adapter-row')).toBeNull();
    await userEvent.click(screen.getByTestId('agent-row-btn-edit'));
    expect(await screen.findByTestId('agent-row-acp-adapter-row')).toBeTruthy();
  });
});
