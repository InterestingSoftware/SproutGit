import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentRosterEntry } from '@sproutgit/types';

const { getSettingMock, setSettingMock, getAgentRosterMock } = vi.hoisted(() => ({
  getSettingMock: vi.fn(),
  setSettingMock: vi.fn(),
  getAgentRosterMock: vi.fn(),
}));

vi.mock('../api.js', () => ({
  api: { getSetting: getSettingMock, setSetting: setSettingMock, getAgentRoster: getAgentRosterMock },
}));

import { loadCommitMessageGeneratorSettings, saveCommitMessageGeneratorSettings } from '../commit-message-generator-settings.js';

const DEFAULT_AGENT = { kind: 'agent', agentId: null };

function agent(id: string, command: string): AgentRosterEntry {
  return { id, name: id, command, args: [], env: {}, mode: 'integrated', acp: true };
}

function load(stored: unknown) {
  getSettingMock.mockResolvedValue(typeof stored === 'string' || stored === null ? stored : JSON.stringify(stored));
  return loadCommitMessageGeneratorSettings();
}

beforeEach(() => {
  vi.clearAllMocks();
  getAgentRosterMock.mockResolvedValue({ agents: [agent('claude', '/opt/bin/claude'), agent('gemini', 'gemini')], defaultAgentId: 'claude' });
});

describe('loadCommitMessageGeneratorSettings', () => {
  it.each([
    ['nothing is stored', null],
    ['the stored value is not JSON', 'not json{'],
    ['the stored value is null', 'null'],
    ['the command has the wrong type', { kind: 'command', command: 123, args: [] }],
    ['the args contain non-strings', { kind: 'command', command: 'echo', args: ['-n', 42] }],
  ])('uses the default agent when %s', async (_name, stored) => {
    expect(await load(stored)).toEqual(DEFAULT_AGENT);
  });

  it.each([
    { kind: 'agent', agentId: 'gemini' },
    { kind: 'agent', agentId: null },
    { kind: 'command', command: 'echo', args: ['hi'] },
  ])('returns a stored setting as-is: %j', async stored => {
    expect(await load(stored)).toEqual(stored);
  });
});

describe('settings saved before commit messages ran over ACP', () => {
  // Spelled out rather than imported: these are exact values in users' databases.
  const PROMPT = 'Write a commit message for this staged diff. Match the style of the recent commit subjects in $SPROUTGIT_RECENT_COMMITS. Output ONLY the commit message, no preamble.';

  it('follows the default agent for an untouched preset of the same CLI', async () => {
    expect(await load({ presetId: 'claude-code', command: 'claude', args: ['-p', PROMPT] })).toEqual(DEFAULT_AGENT);
  });

  it('picks the matching roster agent when it is not the default', async () => {
    expect(await load({ presetId: 'gemini', command: 'gemini', args: ['-p', PROMPT] })).toEqual({ kind: 'agent', agentId: 'gemini' });
  });

  it('keeps running the command when no roster agent matches', async () => {
    expect(await load({ presetId: 'codex', command: 'codex', args: ['exec', PROMPT] })).toEqual({ kind: 'command', command: 'codex', args: ['exec', PROMPT] });
  });

  it('keeps running a preset whose arguments were edited', async () => {
    const args = ['-p', PROMPT, '--model', 'haiku'];
    expect(await load({ presetId: 'claude-code', command: 'claude', args })).toEqual({ kind: 'command', command: 'claude', args });
  });

  it('keeps running a custom command', async () => {
    expect(await load({ presetId: 'custom', command: './my-script', args: ['x'] })).toEqual({ kind: 'command', command: './my-script', args: ['x'] });
  });
});

describe('saveCommitMessageGeneratorSettings', () => {
  it('persists settings as JSON under the expected key', async () => {
    setSettingMock.mockResolvedValue(undefined);
    await saveCommitMessageGeneratorSettings({ kind: 'agent', agentId: 'gemini' });
    expect(setSettingMock).toHaveBeenCalledWith('commitMessageGenerator', '{"kind":"agent","agentId":"gemini"}');
  });
});
