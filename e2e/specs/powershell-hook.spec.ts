/**
 * PowerShell hooks used to hang on macOS and Linux: the script was typed into
 * the terminal, but PowerShell never ran it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gotoHash, createTestRepo, closeAndCleanup } from '../helpers.js';

const canRun = process.platform !== 'win32' && spawnSync('pwsh', ['-Version']).status === 0;

type HookApi = {
  createHook: (args: Record<string, unknown>) => Promise<void>;
  runHook: (args: Record<string, unknown>) => Promise<void>;
};

describe('PowerShell hook', () => {
  let testRepo: string;

  before(function () {
    if (!canRun) this.skip();
  });

  beforeEach(() => {
    testRepo = createTestRepo('powershell-hook');
  });

  afterEach(async () => {
    await closeAndCleanup(testRepo);
  });

  it('runs to the end', async () => {
    await gotoHash(`/workspace?path=${encodeURIComponent(testRepo)}`);
    await expect($('[data-testid="worktree-item"]')).toBeDisplayed();
    const worktreePath = (await $('[data-testid="worktree-item"]').getAttribute('data-path'))!;

    const result = await browser.execute(async (workspacePath: string, worktree: string) => {
      const { api } = window as unknown as { api: HookApi };
      await api.createHook({
        workspacePath, name: 'PowerShell hook', keepOpenOnCompletion: false,
        script: 'foreach ($i in 1..2) {\n  sh -c "sleep 0.1"\n}\nSet-Content ran.txt ok',
        scope: 'worktree', trigger: 'manual', executionTarget: 'trigger_worktree', shell: 'pwsh',
        enabled: true, critical: false, switchOncePerSession: false, switchRunOnCreate: true,
        switchRunOnDelete: true, timeoutSeconds: 60, dependsOn: [],
      });
      const run = api.runHook({ workspacePath, worktreePath: worktree, hookId: 'local:PowerShell hook', trigger: 'manual' });
      return Promise.race([
        run.then(() => 'finished'),
        new Promise<string>(resolve => { setTimeout(() => resolve('hung'), 20_000); }),
      ]);
    }, testRepo, worktreePath);

    expect(result).toBe('finished');
    expect(existsSync(join(worktreePath, 'ran.txt'))).toBe(true);
  });
});
