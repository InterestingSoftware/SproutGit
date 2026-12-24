/**
 * Gives the main process the same PATH the user has in their terminal.
 *
 * An app opened from Finder, the Dock, or a Linux launcher doesn't inherit
 * the PATH set up by the user's shell profile (macOS hands it only
 * `/usr/bin:/bin:/usr/sbin:/sbin`). CLIs installed under the home folder,
 * Homebrew, nvm, etc. — `claude` included — then fail with `spawn … ENOENT`
 * even though they work in a terminal.
 */
import { spawn } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { log } from './telemetry.js';

const SHELL_TIMEOUT_MS = 5_000;
/** Delimits PATH from anything the user's shell profile prints itself. */
const MARKER = '__SPROUTGIT_PATH__';

/** Common CLI install locations, used last so they never shadow the user's own PATH order. */
function fallbackDirs(): string[] {
  return [
    join(homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
}

/** Joins PATH strings in priority order, dropping empty and repeated entries. */
export function mergePaths(...paths: string[]): string {
  return [...new Set(paths.flatMap(p => p.split(delimiter)).filter(Boolean))].join(delimiter);
}

/** Asks the shell, run as a login + interactive shell so every profile file loads, for its PATH. Null if it can't tell us. */
export function readShellPath(shell: string, timeoutMs = SHELL_TIMEOUT_MS): Promise<string | null> {
  return new Promise(resolve => {
    // `printenv` rather than `$PATH`, so this also works in fish. Detached
    // puts the interactive shell in its own session, so it can't take over a
    // terminal the app was started from, and lets a timeout kill its children.
    const child = spawn(
      shell,
      ['-ilc', `printf '%s' ${MARKER}; /usr/bin/printenv PATH; printf '%s' ${MARKER}`],
      {
        cwd: homedir(),
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' }, // no oh-my-zsh update prompt
      },
    );
    const timer = setTimeout(() => {
      try {
        // SIGKILL: interactive shells ignore SIGTERM.
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already exited */
      }
      resolve(null);
    }, timeoutMs);

    let stdout = '';
    child.stdout.on('data', d => {
      stdout += String(d);
      const parts = stdout.split(MARKER);
      // Resolve once PATH is in, without waiting on a slow logout script.
      if (parts.length >= 3) resolve(parts[1]!.trim() || null);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once('close', () => {
      clearTimeout(timer);
      resolve(null); // no-op if PATH was already read
    });
  });
}

let ready: Promise<void> = Promise.resolve();

/**
 * Extends `process.env.PATH`. The common install locations are added
 * immediately; the shell lookup runs in the background so a slow profile
 * doesn't delay the first window. Await `shellPathReady()` before spawning a
 * user-installed CLI. No-op on Windows, where GUI apps already get the full PATH.
 */
export function initShellPath(options: { useShell: boolean }): void {
  if (process.platform === 'win32') return;
  const inherited = process.env.PATH ?? '';
  process.env.PATH = mergePaths(inherited, fallbackDirs().join(delimiter));
  if (!options.useShell) return;

  const shell = process.env.SHELL || userInfo().shell || '/bin/sh';
  ready = readShellPath(shell).then(shellPath => {
    if (!shellPath) {
      log.warn(`[shell-path] could not read PATH from ${shell}; using common install locations`);
      return;
    }
    process.env.PATH = mergePaths(shellPath, inherited, fallbackDirs().join(delimiter));
  });
}

/** Resolves once `process.env.PATH` is final. Never rejects. */
export function shellPathReady(): Promise<void> {
  return ready;
}
