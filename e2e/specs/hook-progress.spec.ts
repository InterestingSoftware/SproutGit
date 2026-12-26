/**
 * Hook progress overlay: every hook run, however it was triggered, shows its
 * progress in the bottom-right corner. A failure stays on screen until
 * dismissed, since the hook's own terminal tab closes when its script exits.
 */
import { gotoHash, createTestRepo, closeAndCleanup, monitorErrors } from '../helpers.js';

const SHELL = process.platform === 'win32' ? 'powershell' : 'bash';

type HookApi = {
  createHook: (args: Record<string, unknown>) => Promise<void>;
  runHook: (args: Record<string, unknown>) => Promise<void>;
};

async function createManualHook(workspacePath: string, name: string, script: string) {
  await browser.execute(
    (args: Record<string, unknown>) => (window as unknown as { api: HookApi }).api.createHook(args),
    {
      workspacePath, name, script, keepOpenOnCompletion: false,
      scope: 'worktree', trigger: 'manual', executionTarget: 'trigger_worktree', shell: SHELL,
      enabled: true, critical: false, switchOncePerSession: false, switchRunOnCreate: true,
      switchRunOnDelete: true, timeoutSeconds: 60, dependsOn: [],
    },
  );
}

/** Starts the hook without waiting for it, so the test can watch it run. */
async function startHook(workspacePath: string, worktreePath: string, name: string) {
  await browser.execute(
    (args: Record<string, unknown>) => { void (window as unknown as { api: HookApi }).api.runHook(args); },
    { workspacePath, worktreePath, hookId: `local:${name}`, trigger: 'manual' },
  );
}

const row = (name: string, state: string) =>
  $(`[data-testid="hook-progress-row"][data-hook-name="${name}"][data-state="${state}"]`);

describe('hook progress overlay', () => {
  let testRepo: string;

  beforeEach(() => {
    testRepo = createTestRepo('hook-progress');
  });

  afterEach(async () => {
    await closeAndCleanup(testRepo);
  });

  it('follows a hook from running to finished, and keeps a failure until dismissed', async () => {
    const assertNoErrors = monitorErrors();
    await gotoHash(`/workspace?path=${encodeURIComponent(testRepo)}`);
    await expect($('[data-testid="worktree-item"]')).toBeDisplayed();
    const worktreePath = (await $('[data-testid="worktree-item"]').getAttribute('data-path'))!;
    const overlay = $('[data-testid="hook-progress-overlay"]');

    await createManualHook(testRepo, 'Slow hook', 'sleep 3');
    await startHook(testRepo, worktreePath, 'Slow hook');
    await expect(row('Slow hook', 'running')).toBeDisplayed();
    await expect(row('Slow hook', 'success')).toBeDisplayed();
    await expect(overlay).not.toBeDisplayed();

    await createManualHook(testRepo, 'Broken hook', 'exit 3');
    await startHook(testRepo, worktreePath, 'Broken hook');
    await expect(row('Broken hook', 'failed')).toBeDisplayed();
    await expect(row('Broken hook', 'failed')).toHaveText(expect.stringContaining('Exited with code 3'));
    await $('[data-testid="btn-dismiss-hook-progress"]').click();
    await expect(overlay).not.toBeDisplayed();

    // An earlier command failing counts, even though the last one succeeds.
    const failThenSucceed = process.platform === 'win32' ? 'Get-Item no-such-file\nWrite-Host ok' : 'false\necho ok';
    await createManualHook(testRepo, 'Half-broken hook', failThenSucceed);
    await startHook(testRepo, worktreePath, 'Half-broken hook');
    await expect(row('Half-broken hook', 'failed')).toBeDisplayed();
    await expect(row('Half-broken hook', 'failed')).toHaveText(expect.stringContaining('Exited with code 1'));

    await assertNoErrors();
  });
});
