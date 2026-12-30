import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError, runCommand, spawnCommand, stopCommand } from '../run-command.js';

const PRINT_ARGS = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

describe('runCommand', { timeout: 20_000 }, () => {
  it('returns what the command printed', async () => {
    await expect(runCommand(process.execPath, ['-e', PRINT_ARGS, 'a b'], { timeoutMs: 15_000 })).resolves.toEqual({ stdout: '["a b"]', stderr: '' });
  });

  it('rejects with stderr when the command fails', async () => {
    const run = runCommand(process.execPath, ['-e', 'console.error("boom"); process.exit(3)'], { timeoutMs: 15_000 });
    await expect(run).rejects.toMatchObject({ message: 'boom', timedOut: false });
  });

  it('stops a command that takes too long', async () => {
    const run = runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 300 });
    await expect(run).rejects.toBeInstanceOf(CommandError);
    await expect(run).rejects.toMatchObject({ timedOut: true });
  });

  it('rejects when the command does not exist', async () => {
    await expect(runCommand('sproutgit-definitely-not-a-real-binary-xyz', [], { timeoutMs: 15_000 })).rejects.toThrow('ENOENT');
  });
});

describe.runIf(process.platform === 'win32')('.cmd scripts on Windows', { timeout: 20_000 }, () => {
  let dir: string;
  let script: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sg run & command-'));
    script = join(dir, 'tool.cmd');
    writeFileSync(script, `@"${process.execPath}" %*\r\n`);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('passes arguments through unchanged, without running anything in them', async () => {
    const args = ['pkg@^1.2.3', 'C:\\Users\\A & B\\data', '100%', '%PATH%', 'a"b', '& echo injected'];
    const printArgs = join(dir, 'print-args.js');
    writeFileSync(printArgs, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const { stdout } = await runCommand(script, [printArgs, ...args], { timeoutMs: 15_000 });
    expect(JSON.parse(stdout)).toEqual(args);
  });

  it('stopCommand() also ends the program the script started', async () => {
    const wait = join(dir, 'wait.js');
    writeFileSync(wait, 'console.log(process.pid); setInterval(() => {}, 1000)');
    const child = spawnCommand(script, [wait]);
    const pid = Number(await new Promise<string>(resolve => { child.stdout.once('data', d => resolve(String(d))); }));
    expect(pid).not.toBe(child.pid);

    stopCommand(child);

    // Signal 0 only checks whether the process exists.
    await expect.poll(() => {
      try {
        process.kill(pid, 0);
        return 'running';
      } catch {
        return 'ended';
      }
    }, { timeout: 5_000 }).toBe('ended');
  });
});
