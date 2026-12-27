import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as pty from 'node-pty';
import { buildPowershellLaunch } from '../powershell-hook.js';

/** Runs the script in a real terminal, as a hook run does. `until` ends a shell that stays open. */
function run(script: string, keepOpen = false, until?: string): Promise<{ exitCode: number; output: string }> {
  return new Promise(resolve => {
    const { args, env } = buildPowershellLaunch(script, keepOpen);
    const proc = pty.spawn('pwsh', args, { cols: 200, rows: 24, env: { ...process.env, ...env } });
    let output = '';
    let ended = false;
    proc.onData(data => {
      output += data;
      // PowerShell's prompt waits for the terminal to report the cursor position.
      if (data.includes('\x1b[6n')) proc.write('\x1b[1;1R');
      if (until && !ended && output.includes(until)) {
        ended = true;
        proc.kill('SIGKILL');
      }
    });
    proc.onExit(({ exitCode }) => resolve({ exitCode, output }));
  });
}

const canRun = process.platform !== 'win32' && spawnSync('pwsh', ['-Version']).status === 0;

// Windows still types the script into PowerShell, so this only covers macOS and Linux.
describe.skipIf(!canRun)('buildPowershellLaunch', { timeout: 30_000 }, () => {
  it.each([
    ['is one line', 'echo ok', 0],
    ['has a block', 'foreach ($i in 1..2) {\n  echo "n $i"\n}\necho ok', 0],
    ['runs another program', 'sh -c "sleep 0.2"\necho ok', 0],
    ['is long', 'echo "a line of a long script"\n'.repeat(400), 0],
    ['contains quotes', `echo "it's" 'a "test"'\n# don't`, 0],
    ['is empty', '', 0],
    ['runs a program that fails', 'sh -c "exit 7"\necho ok', 7],
    ['has a failing cmdlet before the end', 'Get-Item no-such-file # comment\necho ok', 1],
    ['fails twice', 'sh -c "exit 7"; sh -c "exit 8"\necho ok', 7],
    ['handles a failure', 'if (-not (Test-Path nope)) { echo missing }\ntry { throw 1 } catch { echo caught }', 0],
    ['ends in a here-string', '$x = @"\nhi\n"@\necho $x', 0],
    ['imports a namespace', 'using namespace System.IO\n[Path]::GetFileName("/a/b")', 0],
    ['checks a failure itself', 'sh -c "exit 7"\nif (-not $?) { exit 5 }', 5],
    ['starts a background job', 'echo a &\necho ok', 0],
    ['exits on purpose', 'exit 3\necho no', 3],
    ['throws', "throw 'oops'\necho no", 1],
    ['has a syntax error', 'echo ok )', 1],
  ])('finishes when the script %s', async (_name, script, expected) => {
    const { exitCode, output } = await run(script);
    expect(exitCode, output).toBe(expected);
  });

  it('keeps the terminal open, with the variables of the script', async () => {
    const { output } = await run('$answer = 40 + 2\nfunction prompt { "still open: $answer>" }', true, 'still open: 42>');
    expect(output).toContain('still open: 42>');
  });
});
