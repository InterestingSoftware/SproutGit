/**
 * Installs an adapter and talks to it with real processes, through a stand-in
 * for npm that is laid out on disk like the real one. On Windows that means
 * `.cmd` files next to Unix scripts of the same name, which is what broke
 * installs there. The folders have spaces and an `&`, like some user names.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AcpAdapterInstallEvent, AgentRosterEntry } from '@sproutgit/types';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() }, ipcMain: { handle: vi.fn() } }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
// agents.ts pulls in the PTY manager, which these tests never use.
vi.mock('../terminal.js', () => ({ manager: { spawn: vi.fn() }, sessionWindows: new Map() }));

import { acpAdapterInstallDir, findAcpAdapter, installAcpAdapter } from '../acp-adapters.js';
import { runAgentPrompt } from '../acp-agent.js';
import { getAcpLaunchSpecForAgent } from '../agents.js';
import { resolveCommandPath } from '../tool-test-helpers.js';

const NPM_PACKAGE = '@agentclientprotocol/claude-agent-acp';
const AGENT_FIXTURE = join(process.cwd(), 'src/main/ipc/__tests__/fixtures/one-shot-acp-agent.mjs');
const NPM_FIXTURE = join(process.cwd(), 'src/main/ipc/__tests__/fixtures/fake-npm.mjs');
const agent: AgentRosterEntry = { id: 'a', name: 'Claude', command: 'claude', args: [], env: { MODE: 'echo' }, mode: 'integrated', acp: true };

describe('installing an ACP adapter', { timeout: 30_000 }, () => {
  let root: string;
  let userDataPath: string;

  beforeEach(() => {
    // The temp folder can be a short name (RUNNER~1) on Windows, which `where` spells out.
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sg acp & install-')));
    userDataPath = join(root, 'user data');
    const npmDir = join(root, 'node js');
    mkdirSync(npmDir);
    writeFileSync(join(npmDir, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${NPM_FIXTURE}" "$@"\n`);
    chmodSync(join(npmDir, 'npm'), 0o755);
    writeFileSync(join(npmDir, 'npm.cmd'), `@"${process.execPath}" "${NPM_FIXTURE}" %*\r\n`);

    // Only what the test needs, so an adapter or npm on this machine isn't found.
    const systemDirs = process.platform === 'win32' ? [join(process.env.SystemRoot!, 'System32')] : ['/usr/bin', '/bin'];
    vi.stubEnv('PATH', [npmDir, ...systemDirs].join(delimiter));
    vi.stubEnv('FAKE_NPM_BIN', 'claude-agent-acp');
    vi.stubEnv('FAKE_NPM_BIN_SCRIPT', AGENT_FIXTURE);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    // Windows can hold a folder for a moment after the process in it ends.
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('finds the npm that this platform can start', async () => {
    expect(await resolveCommandPath('npm')).toBe(join(root, 'node js', process.platform === 'win32' ? 'npm.cmd' : 'npm'));
  });

  it('installs the latest version, which can then answer a prompt', async () => {
    const events: AcpAdapterInstallEvent[] = [];
    await installAcpAdapter(userDataPath, NPM_PACKAGE, event => events.push(event));
    expect(events.at(-1)).toMatchObject({ status: 'done' });

    const adapter = await findAcpAdapter(userDataPath, getAcpLaunchSpecForAgent(agent)!);
    expect(adapter?.version).toBe('9.8.7');
    expect(adapter?.binPath.startsWith(acpAdapterInstallDir(userDataPath, NPM_PACKAGE))).toBe(true);

    await expect(runAgentPrompt({ agent, prompt: 'hello', cwd: root, userDataPath, timeoutMs: 15_000 })).resolves.toBe('echo: hello');
  });
});
