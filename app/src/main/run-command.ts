/**
 * Starts CLIs the user installed, such as npm and the agents.
 *
 * On Windows most of these are `.cmd` scripts, which Node won't start without
 * a shell. cross-spawn runs them through cmd.exe with every argument escaped,
 * and starts everything else directly. On macOS and Linux it is plain spawn().
 */
import { execFileSync, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crossSpawn from 'cross-spawn';

const TASKKILL_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_CHARS = 5 * 1024 * 1024;

type CommandOptions = { cwd?: string; env?: NodeJS.ProcessEnv };

/** Starts `command` with piped stdio. End it with stopCommand(), not `child.kill()`. */
export function spawnCommand(command: string, args: string[], options: CommandOptions = {}): ChildProcessWithoutNullStreams {
  return crossSpawn.spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

/**
 * Ends a process from spawnCommand(). A `.cmd` script's process is cmd.exe, and
 * killing only that leaves the program it started running, so there the whole
 * tree is ended. Waits for it, so the folder it ran in can be deleted next.
 */
export function stopCommand(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid !== undefined && /cmd\.exe$/i.test(child.spawnfile)) {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: TASKKILL_TIMEOUT_MS,
        windowsHide: true,
      });
      return;
    } catch {
      // already exited, or taskkill is unavailable
    }
  }
  child.kill();
}

/** A command that ran but failed or was stopped, with what it printed. */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly stdout: string,
    readonly stderr: string,
    readonly timedOut: boolean,
  ) {
    super(message);
    this.name = 'CommandError';
  }
}

/**
 * Runs `command` to completion with no input and returns what it printed.
 * Rejects if it can't start, exits with an error, or takes longer than `timeoutMs`.
 */
export async function runCommand(
  command: string,
  args: string[],
  { timeoutMs, ...options }: CommandOptions & { timeoutMs: number },
): Promise<{ stdout: string; stderr: string }> {
  const child = spawnCommand(command, args, options);
  child.stdin.on('error', () => undefined); // it may exit without reading stdin
  child.stdin.end();

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const fail = (message: string, timedOut = false) => {
      clearTimeout(timer);
      reject(new CommandError(message, stdout, stderr, timedOut));
    };
    const collect = (append: (text: string) => void) => (text: string) => {
      append(text);
      if (stdout.length + stderr.length <= MAX_OUTPUT_CHARS) return;
      fail(`"${command}" printed too much output.`);
      stopCommand(child);
    };
    const timer = setTimeout(() => {
      fail(`"${command}" timed out after ${timeoutMs / 1000}s.`, true);
      stopCommand(child);
    }, timeoutMs);

    child.stdout.setEncoding('utf8').on('data', collect(text => { stdout += text; }));
    child.stderr.setEncoding('utf8').on('data', collect(text => { stderr += text; }));
    child.once('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', code => {
      if (code !== 0) {
        fail(stderr.trim() || `"${command}" exited with code ${code}.`);
        return;
      }
      clearTimeout(timer);
      resolve({ stdout, stderr });
    });
  });
}
