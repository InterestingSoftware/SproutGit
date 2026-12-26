import { describe, it, expect, vi, beforeEach } from 'vitest';

const { handleMock, runAgentPromptMock, getAgentConfigMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  runAgentPromptMock: vi.fn(),
  getAgentConfigMock: vi.fn(),
}));

vi.mock('electron', () => ({ ipcMain: { handle: handleMock } }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@sproutgit/database', () => ({
  getAgentRoster: () => ({
    agents: [{ id: 'a', name: 'Agent', env: {}, ...getAgentConfigMock() }],
    defaultAgentId: 'a',
  }),
  resolveRosterAgent: (roster: { agents: unknown[] }) => roster.agents[0],
}));
vi.mock('../terminal.js', () => ({ manager: { spawn: vi.fn() }, sessionWindows: new Map() }));
vi.mock('../acp-agent.js', () => ({ runAgentPrompt: runAgentPromptMock }));

import { registerProjectIdeaGeneratorHandlers } from '../project-idea-generator.js';

type Handler = (event: unknown, args: { pitch: string }) => Promise<unknown>;

function getRegisteredHandler(): Handler {
  registerProjectIdeaGeneratorHandlers({} as never, '/userdata');
  const call = handleMock.mock.calls.find(c => c[0] === 'projectIdea:generate');
  if (!call) throw new Error('projectIdea:generate handler was not registered');
  return call[1] as Handler;
}

describe('projectIdea:generate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses to run with an empty pitch', async () => {
    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: '   ' });
    expect(result).toEqual({ error: 'Describe your project idea first.' });
    expect(runAgentPromptMock).not.toHaveBeenCalled();
  });

  it('refuses to run when no agent is configured', async () => {
    getAgentConfigMock.mockReturnValue({ command: '', args: [], mode: 'terminal' });
    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'a cli tool' });
    expect(result).toEqual({ error: 'No AI agent configured. Set one in Settings → AI.' });
    expect(runAgentPromptMock).not.toHaveBeenCalled();
  });

  it("explains when the default agent doesn't speak ACP", async () => {
    getAgentConfigMock.mockReturnValue({ name: 'Aider', command: 'aider', args: [], mode: 'terminal', acp: false });
    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'a cli tool' });
    expect(result).toEqual({ error: expect.stringContaining("(Aider) doesn't support the Agent Client Protocol") });
    expect(runAgentPromptMock).not.toHaveBeenCalled();
  });

  it('asks the default agent over ACP and parses the JSON response', async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockResolvedValue('{"name": "Release Notes CLI", "techStack": "Node.js + TypeScript", "description": "Turns changelogs into release notes."}');

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'a cli that turns a changelog into release notes' });

    expect(result).toEqual({
      name: 'release-notes-cli',
      techStack: 'Node.js + TypeScript',
      description: 'Turns changelogs into release notes.',
    });
    expect(runAgentPromptMock).toHaveBeenCalledWith(expect.objectContaining({
      agent: expect.objectContaining({ command: 'claude' }),
      prompt: expect.stringContaining('a cli that turns a changelog into release notes'),
      userDataPath: '/userdata',
    }));
  });

  it('extracts a JSON object even when the agent wraps it in prose', async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockResolvedValue('Sure! Here you go:\n{"name": "Foo Bar", "techStack": "Python", "description": "does foo"}\nHope that helps!');

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'an idea' });

    expect(result).toEqual({ name: 'foo-bar', techStack: 'Python', description: 'does foo' });
  });

  it('slugifies a name with characters unsafe for a folder/branch name', async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockResolvedValue('{"name": "My Cool App!! 2.0", "techStack": "x", "description": "y"}');

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'an idea' });

    expect(result).toEqual({ name: 'my-cool-app-2-0', techStack: 'x', description: 'y' });
  });

  it('errors when the agent does not return usable JSON', async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockResolvedValue('not json at all');

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'an idea' });

    expect(result).toEqual({ error: 'The agent did not return a usable response.' });
  });

  it('errors when the parsed JSON is missing expected fields', async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockResolvedValue('{"name": "foo"}');

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'an idea' });

    expect(result).toEqual({ error: 'The agent response was missing expected fields.' });
  });

  it("surfaces the agent's error", async () => {
    getAgentConfigMock.mockReturnValue({ command: 'claude', args: [], mode: 'terminal' });
    runAgentPromptMock.mockRejectedValue(new Error('auth error: not logged in'));

    const handler = getRegisteredHandler();
    const result = await handler({}, { pitch: 'an idea' });
    expect(result).toEqual({ error: 'auth error: not logged in' });
  });
});
