import { describe, it, expect, vi, beforeEach } from 'vitest';

const { handleMock, getStagedDiffMock, getRecentCommitSubjectsMock, execFileMock, runAgentPromptMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  getStagedDiffMock: vi.fn(),
  getRecentCommitSubjectsMock: vi.fn(),
  execFileMock: vi.fn(),
  runAgentPromptMock: vi.fn(),
}));

vi.mock('electron', () => ({ ipcMain: { handle: handleMock } }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@sproutgit/git', () => ({
  getStagedDiff: (...args: unknown[]) => getStagedDiffMock(...args),
  getRecentCommitSubjects: (...args: unknown[]) => getRecentCommitSubjectsMock(...args),
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: (...args: unknown[]) => execFileMock(...args),
}));
vi.mock('../terminal.js', () => ({ manager: { spawn: vi.fn() }, sessionWindows: new Map() }));
vi.mock('../acp-agent.js', () => ({ runAgentPrompt: runAgentPromptMock }));
vi.mock('@sproutgit/database', async importOriginal => ({
  ...await importOriginal<typeof import('@sproutgit/database')>(),
  getAgentRoster: () => ({
    agents: [
      { id: 'a', name: 'Claude Code', command: 'claude', args: [], env: {}, mode: 'integrated', acp: true },
      { id: 'b', name: 'Gemini CLI', command: 'gemini', args: [], env: {}, mode: 'integrated', acp: true },
      { id: 'c', name: 'Aider', command: 'aider', args: [], env: {}, mode: 'terminal', acp: false },
    ],
    defaultAgentId: 'a',
  }),
}));

import type { CommitMessageGeneratorSettings } from '@sproutgit/types';
import { registerCommitMessageGeneratorHandlers } from '../commit-message-generator.js';

type Handler = (event: unknown, args: {
  workspacePath: string;
  worktreePath: string;
  settings: CommitMessageGeneratorSettings;
}) => Promise<unknown>;

function getRegisteredHandler(): Handler {
  registerCommitMessageGeneratorHandlers({} as never, '/userdata');
  const call = handleMock.mock.calls.find(c => c[0] === 'commitmsg:generate');
  if (!call) throw new Error('commitmsg:generate handler was not registered');
  return call[1] as Handler;
}

const baseArgs: Parameters<Handler>[1] = {
  workspacePath: '/ws',
  worktreePath: '/ws/.sproutgit/worktrees/main',
  settings: { kind: 'command', command: 'claude', args: ['-p', 'write a commit message'] },
};

describe('commitmsg:generate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses to run when no command is configured', async () => {
    const handler = getRegisteredHandler();
    const result = await handler({}, { ...baseArgs, settings: { kind: 'command', command: '', args: [] } });
    expect(result).toEqual({ error: 'No commit message generator configured. Choose an agent or enter a command in Settings.' });
    expect(getStagedDiffMock).not.toHaveBeenCalled();
  });

  it('refuses to run when the staged diff is empty', async () => {
    getStagedDiffMock.mockResolvedValue('   \n');
    const handler = getRegisteredHandler();
    const result = await handler({}, baseArgs);
    expect(result).toEqual({ error: 'No staged changes to generate a message for.' });
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('writes the staged diff to stdin and returns the trimmed stdout as the message', async () => {
    getStagedDiffMock.mockResolvedValue('diff --git a/foo b/foo\n+bar\n');
    getRecentCommitSubjectsMock.mockResolvedValue(['fix: bar', 'feat: foo']);
    const stdinWrite = vi.fn();
    const stdinEnd = vi.fn();
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      callback(null, '  feat: add bar\n', '');
      return { stdin: { write: stdinWrite, end: stdinEnd, on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    const result = await handler({}, baseArgs);

    expect(result).toEqual({ message: 'feat: add bar' });
    expect(stdinWrite).toHaveBeenCalledWith('diff --git a/foo b/foo\n+bar\n');
    expect(stdinEnd).toHaveBeenCalled();

    const [command, args, options] = execFileMock.mock.calls[0]!;
    expect(command).toBe('claude');
    expect(args).toEqual(['-p', 'write a commit message']);
    expect(options.cwd).toBe(baseArgs.worktreePath);
    expect(options.env.SPROUTGIT_RECENT_COMMITS).toBe('fix: bar\nfeat: foo');
    expect(options.env.SPROUTGIT_WORKTREE).toBe(baseArgs.worktreePath);
  });

  it('substitutes $SPROUTGIT_* tokens in args before spawning', async () => {
    getStagedDiffMock.mockResolvedValue('some diff');
    getRecentCommitSubjectsMock.mockResolvedValue(['fix: bar']);
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      callback(null, 'chore: x', '');
      return { stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    await handler({}, {
      ...baseArgs,
      settings: { kind: 'command', command: 'claude', args: ['-p', 'style ref: $SPROUTGIT_RECENT_COMMITS'] },
    });

    const [, args] = execFileMock.mock.calls[0]!;
    expect(args).toEqual(['-p', 'style ref: fix: bar']);
  });

  it('leaves unpaired braces around $SPROUTGIT_* tokens untouched', async () => {
    getStagedDiffMock.mockResolvedValue('some diff');
    getRecentCommitSubjectsMock.mockResolvedValue(['fix: bar']);
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      callback(null, 'chore: x', '');
      return { stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    await handler({}, {
      ...baseArgs,
      settings: {
        kind: 'command',
        command: 'claude',
        args: ['-p', 'unpaired: ${SPROUTGIT_RECENT_COMMITS and $SPROUTGIT_RECENT_COMMITS}'],
      },
    });

    const [, args] = execFileMock.mock.calls[0]!;
    // The bare `$SPROUTGIT_RECENT_COMMITS` before the stray "}" still substitutes;
    // the malformed `${...` (missing closing brace) is left as-is.
    expect(args).toEqual(['-p', 'unpaired: ${SPROUTGIT_RECENT_COMMITS and fix: bar}']);
  });

  it('reports a timeout as a distinct error', async () => {
    getStagedDiffMock.mockResolvedValue('some diff');
    getRecentCommitSubjectsMock.mockResolvedValue([]);
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      const err = Object.assign(new Error('killed'), { killed: true });
      callback(err, '', '');
      return { stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    const result = await handler({}, baseArgs);
    expect(result).toEqual({ error: 'Generator timed out after 90s.' });
  });

  it('surfaces stderr when the command exits non-zero', async () => {
    getStagedDiffMock.mockResolvedValue('some diff');
    getRecentCommitSubjectsMock.mockResolvedValue([]);
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      callback(new Error('exit 1'), '', 'auth error: not logged in\n');
      return { stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    const result = await handler({}, baseArgs);
    expect(result).toEqual({ error: 'auth error: not logged in' });
  });

  it('treats empty stdout as a failure', async () => {
    getStagedDiffMock.mockResolvedValue('some diff');
    getRecentCommitSubjectsMock.mockResolvedValue([]);
    execFileMock.mockImplementation((_cmd, _args, _opts, callback: (...cbArgs: unknown[]) => void) => {
      callback(null, '   ', '');
      return { stdin: { write: vi.fn(), end: vi.fn(), on: vi.fn() } };
    });

    const handler = getRegisteredHandler();
    const result = await handler({}, baseArgs);
    expect(result).toEqual({ error: 'Generator produced no output.' });
  });

  describe('with an agent', () => {
    beforeEach(() => {
      getStagedDiffMock.mockResolvedValue('diff --git a/foo b/foo\n+bar\n');
      getRecentCommitSubjectsMock.mockResolvedValue(['fix: bar']);
    });

    const withAgent = (agentId: string | null) => ({ ...baseArgs, settings: { kind: 'agent' as const, agentId } });

    it('sends the diff and recent subjects to the default agent, and returns the tagged message', async () => {
      runAgentPromptMock.mockResolvedValue('Heads up!\n<commit_message>\nfeat: add bar\n\nWhy not.\n</commit_message>');
      const result = await getRegisteredHandler()({}, withAgent(null));

      expect(result).toEqual({ message: 'feat: add bar\n\nWhy not.' });
      expect(execFileMock).not.toHaveBeenCalled();
      const call = runAgentPromptMock.mock.calls[0]![0] as { agent: { id: string }; prompt: string; cwd: string };
      expect(call.agent.id).toBe('a');
      expect(call.cwd).toBe(baseArgs.worktreePath);
      expect(call.prompt).toContain('+bar');
      expect(call.prompt).toContain('fix: bar');
    });

    it('uses the chosen agent', async () => {
      runAgentPromptMock.mockResolvedValue('<commit_message>x</commit_message>');
      await getRegisteredHandler()({}, withAgent('b'));
      expect(runAgentPromptMock).toHaveBeenCalledWith(expect.objectContaining({ agent: expect.objectContaining({ id: 'b' }) }));
    });

    it('uses the whole answer when the agent leaves the tags out', async () => {
      runAgentPromptMock.mockResolvedValue('feat: add bar');
      expect(await getRegisteredHandler()({}, withAgent(null))).toEqual({ message: 'feat: add bar' });
    });

    it('treats an empty answer as a failure', async () => {
      runAgentPromptMock.mockResolvedValue('<commit_message></commit_message>');
      expect(await getRegisteredHandler()({}, withAgent(null))).toEqual({ error: 'Claude Code returned an empty answer.' });
    });

    it("surfaces the agent's error", async () => {
      runAgentPromptMock.mockRejectedValue(new Error('not logged in'));
      expect(await getRegisteredHandler()({}, withAgent(null))).toEqual({ error: 'not logged in' });
    });

    it("explains when the agent doesn't speak ACP", async () => {
      expect(await getRegisteredHandler()({}, withAgent('c'))).toEqual({ error: expect.stringContaining("Aider doesn't support the Agent Client Protocol") });
      expect(runAgentPromptMock).not.toHaveBeenCalled();
    });
  });
});
