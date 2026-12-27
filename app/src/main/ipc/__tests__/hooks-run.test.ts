import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BrowserWindow } from 'electron';
import type { HookFileDefinition } from '@sproutgit/types';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

// Stands in for the PTYs: a hook's script is just the exit code it ends with, or "wait" to never end.
const { runs } = vi.hoisted(() => ({ runs: [] as { label: string; cwd: string; script: string }[] }));
// Type the script as it is, without the code that detects failing commands (see hook-script.test.ts).
vi.mock('../../hook-script.js', () => ({ buildHookInput: (_shell: string, script: string) => ({ lines: [script], env: {} }) }));
vi.mock('../terminal.js', () => ({
  sessionWindows: new Map(),
  manager: {
    spawn: ({ label, cwd }: { label: string; cwd: string }) => String(runs.push({ label, cwd, script: '' }) - 1),
    write: (id: string, data: string) => { runs[Number(id)]!.script ||= data.trim(); },
    close: vi.fn(),
    getMeta: () => ({}),
  },
  registerHookExitHandler: (id: string, onExit: (code: number) => void) => {
    const { script } = runs[Number(id)]!;
    if (script !== 'wait') setTimeout(() => onExit(Number(script)), 0);
  },
}));

import { openConfigDb, type ConfigDb } from '@sproutgit/database';
import { runTriggerHooks, type RunTriggerHooksArgs } from '../hooks.js';
import { listHookRuns } from '../workspace.js';
import { localHooksFilePath } from '../../hooks-file.js';

const win = { isDestroyed: () => false, webContents: { send: () => undefined } } as unknown as BrowserWindow;

describe('runTriggerHooks', () => {
  let workspacePath: string;
  let worktreePath: string;
  let configDb: ConfigDb;

  beforeEach(() => {
    runs.length = 0;
    workspacePath = mkdtempSync(join(tmpdir(), 'sg-run-hooks-'));
    worktreePath = mkdtempSync(join(tmpdir(), 'sg-run-hooks-wt-'));
    configDb = openConfigDb(join(workspacePath, 'config.db'));
    return () => {
      configDb.close();
      rmSync(workspacePath, { recursive: true, force: true });
      rmSync(worktreePath, { recursive: true, force: true });
    };
  });

  function run(trigger: RunTriggerHooksArgs['trigger'], hooks: (Partial<HookFileDefinition> & { name: string })[], initiatingWorktreePath?: string): Promise<void> {
    const file = localHooksFilePath(workspacePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      version: 1,
      hooks: hooks.map(hook => ({ trigger, executionTarget: 'trigger_worktree', shell: 'bash', script: '0', ...hook })),
    }));
    return runTriggerHooks({ workspacePath, trigger, worktreePath, initiatingWorktreePath: initiatingWorktreePath ?? null }, win, configDb);
  }

  it('stops the operation when a critical hook fails before it', async () => {
    await expect(run('before_worktree_remove', [{ name: 'check', script: '2', critical: true }, { name: 'later' }]))
      .rejects.toThrow('Stopped by the critical hook "check"');
    expect(runs.map(r => r.label)).toEqual(['check']);
  });

  it('carries on when a hook that is not critical fails', async () => {
    await run('before_worktree_remove', [{ name: 'check', script: '2' }, { name: 'later' }]);
    expect(runs.map(r => r.label)).toEqual(['check', 'later']);
  });

  it('runs hooks after the ones they depend on, and skips them if those failed', async () => {
    await run('after_worktree_create', [
      { name: 'serve', dependsOn: ['install'] },
      { name: 'install' },
      { name: 'report', dependsOn: ['test'] },
      { name: 'test', script: '1' },
    ]);
    expect(runs.map(r => r.label)).toEqual(['install', 'serve', 'test']);
  });

  it('runs each hook in the folder its execution target names', async () => {
    await run('after_worktree_create', [
      { name: 'trigger' },
      { name: 'initiating', executionTarget: 'initiating_worktree' },
      { name: 'workspace', executionTarget: 'workspace' },
    ], tmpdir());
    expect(runs.map(r => r.cwd)).toEqual([worktreePath, tmpdir(), workspacePath]);
  });

  it('does not wait for a hook that keeps its terminal open', async () => {
    await run('after_worktree_create', [{ name: 'server', script: 'wait', keepOpenOnCompletion: true }, { name: 'next' }]);
    expect(runs.map(r => r.label)).toEqual(['server', 'next']);
  });

  it('records every run in the audit log', async () => {
    await run('after_worktree_create', [{ name: 'a', script: '1' }, { name: 'b', dependsOn: ['a'] }, { name: 'c' }]);
    const log = listHookRuns(workspacePath, worktreePath).map(r => [r.hookName, r.status]);
    expect(log.sort()).toEqual([['a', 'failure'], ['b', 'skipped'], ['c', 'success']]);
  });
});
