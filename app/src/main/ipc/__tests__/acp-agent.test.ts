import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import type { AgentRosterEntry } from '@sproutgit/types';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
// agents.ts pulls in the PTY manager, which these tests never use.
vi.mock('../terminal.js', () => ({ manager: { spawn: vi.fn() }, sessionWindows: new Map() }));

import { oneShotSessionMeta, runAgentPrompt } from '../acp-agent.js';
import { getAcpLaunchSpec } from '../agents.js';

// Runs a real agent process over real stdio, like chat-acp-integration.test.ts.
const FIXTURE = join(process.cwd(), 'src/main/ipc/__tests__/fixtures/one-shot-acp-agent.mjs');

function run(mode: string, overrides: Partial<AgentRosterEntry> = {}, timeoutMs = 10_000): Promise<string> {
  return runAgentPrompt({
    agent: { id: 'a', name: 'Test', command: process.execPath, args: [FIXTURE], env: { MODE: mode }, mode: 'terminal', acp: true, ...overrides },
    prompt: 'hello',
    cwd: process.cwd(),
    userDataPath: '/tmp/sg-test-userdata',
    timeoutMs,
  });
}

describe('runAgentPrompt', { timeout: 15_000 }, () => {
  it('sends the prompt and returns the streamed answer as one string', async () => {
    await expect(run('echo')).resolves.toBe('echo: hello');
  });

  it('starts the session in the given folder, with no tools for Claude Code', async () => {
    const session = JSON.parse(await run('session')) as unknown;
    expect(session).toMatchObject({
      cwd: process.cwd(),
      mcpServers: [],
      _meta: { claudeCode: { options: { tools: [], persistSession: false } } },
    });
  });

  it("takes the model and effort from Claude Code's arguments, but nothing that could give it tools", () => {
    const spec = getAcpLaunchSpec('claude', ['--model', 'haiku', '--effort', 'low', '--allowedTools', 'Bash', '--mcp-config', 'x.json', '--tools', 'Bash'])!;
    expect(oneShotSessionMeta(spec)).toEqual({ claudeCode: { options: { model: 'haiku', effort: 'low', tools: [], persistSession: false } } });
  });

  it('turns down permission requests', async () => {
    await expect(run('permission')).resolves.toBe('{"outcome":"selected","optionId":"no"}');
  });

  it("reports the agent's own error when it exits at startup", async () => {
    await expect(run('crash')).rejects.toThrow('not logged in');
  });

  it("reports the agent's own error when it exits mid-turn", async () => {
    await expect(run('crash-mid-turn')).rejects.toThrow('ran out of credit');
  });

  it('says so when the agent is not signed in', async () => {
    await expect(run('signed-out')).rejects.toThrow("Test isn't signed in.");
  });

  it('gives up after the timeout', async () => {
    await expect(run('hang', {}, 1500)).rejects.toThrow('Timed out after 1.5s.');
  });

  it('reports a turn the agent ended early', async () => {
    await expect(run('refuse')).rejects.toThrow('declined');
  });

  it('refuses an agent that does not speak ACP', async () => {
    await expect(run('echo', { acp: false })).rejects.toThrow('does not support Agent Client Protocol');
  });
});
