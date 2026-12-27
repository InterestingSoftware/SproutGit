import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as pty from 'node-pty';
import type { WorkspaceHookShell } from '@sproutgit/types';
import { buildHookInput } from '../hook-script.js';

/** Feeds the script to a real interactive shell, exactly as a hook run does. */
function run(shell: WorkspaceHookShell, script: string): Promise<{ exitCode: number; output: string }> {
  return new Promise(resolve => {
    const input = buildHookInput(shell, script, false);
    const proc = pty.spawn(shell, [], { cols: 200, rows: 24, env: { ...process.env, ...input.env } });
    let output = '';
    proc.onData(data => { output += data; });
    proc.onExit(({ exitCode }) => resolve({ exitCode, output }));
    for (const line of input.lines) proc.write(line + '\r');
  });
}

const installed = (shell: string) => spawnSync(shell, ['-c', 'exit 0']).status === 0;

// Running bash/zsh this way is only meaningful on a POSIX pty; the hook
// progress E2E spec covers PowerShell on Windows.
describe.each(['bash', 'zsh'] as const)('buildHookInput in %s', shell => {
  it.skipIf(process.platform === 'win32' || !installed(shell)).each([
    ['every command succeeds', 'true\necho ok', 0],
    ['an earlier command fails', 'false\necho ok', 1],
    ['an earlier command fails with its own code', 'sh -c "exit 7"\nfalse\necho ok', 7],
    ['the last command fails', 'echo ok\n(exit 3)', 3],
    ['a command inside a loop fails', 'for i in 1 2; do\n  [ $i = 2 ]\ndone\necho ok', 1],
    ['the script handles the failure', 'false || true\nif false; then echo no; fi\necho ok', 0],
    ['a function recovers from a failure inside it', 'f() { false; true; }\nf\necho ok', 0],
    ['a function fails', 'f() { return 4; }\nf\necho ok', 4],
    ['a function fails inside a condition', 'f() { return 4; }\nif f; then echo no; else echo yes; fi\nf || true\necho ok', 0],
    ['a nested function fails', 'g() { return 3; }\nf() { g; }\nf\necho ok', 3],
    ['the script exits early on purpose', 'exit 0\nfalse', 0],
    ['the script uses set -e', 'set -euo pipefail\nfalse\necho ok', 1],
    ['the last command is a failed && list', 'false && true', 1],
    ['there is a syntax error', 'echo ok )\necho ok', 1],
    ['a long script fails near the start', `false\n${'echo "a line of a long script"\n'.repeat(300)}`, 1],
    ['the script contains quotes', `echo "it's" 'a "test"'\nfalse\necho 'ok'`, 1],
    ['the script is only comments', "#!/usr/bin/env bash\n# don't do anything", 0],
    ['the script is empty', '', 0],
  ])('when %s', async (_name, script, expected) => {
    const { exitCode, output } = await run(shell, script);
    expect(exitCode, output).toBe(expected);
  });

  it.skipIf(process.platform === 'win32' || !installed(shell))('keeps running after a failure', async () => {
    // Check the exit code, because the terminal's last output can be lost when the shell exits.
    const { exitCode, output } = await run(shell, 'false\nexit 5');
    expect(exitCode, output).toBe(5);
  });
});

it('types a keep-open script as it is, so its shell never exits', () => {
  expect(buildHookInput('bash', 'false\necho ok', true)).toEqual({ lines: ['false', 'echo ok'], env: {} });
  if (process.platform === 'win32') expect(buildHookInput('powershell', 'Get-Item nope', true)).toEqual({ lines: ['Get-Item nope'], env: {} });
});
