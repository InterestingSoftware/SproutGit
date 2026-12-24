import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { initShellPath, mergePaths, readShellPath, shellPathReady } from '../shell-path.js';

describe('mergePaths', () => {
  it('keeps the first occurrence of each entry and drops empty ones', () => {
    expect(mergePaths(['/a', '/b'].join(delimiter), '', ['/b', '/c'].join(delimiter))).toBe(['/a', '/b', '/c'].join(delimiter));
  });
});

// Real child processes: a stand-in shell that runs a "profile" and then the
// command it was given, as a login shell would.
describe.skipIf(process.platform === 'win32')('shell PATH lookup', () => {
  let dir: string;
  const original = { PATH: process.env.PATH, SHELL: process.env.SHELL };

  function fakeShell(profile: string): string {
    const file = join(dir, 'fake-shell');
    writeFileSync(file, `#!/bin/sh\n${profile}\neval "$2"\n`);
    chmodSync(file, 0o755);
    return file;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sg-shell-path-'));
  });

  afterEach(() => {
    process.env.PATH = original.PATH;
    if (original.SHELL === undefined) delete process.env.SHELL;
    else process.env.SHELL = original.SHELL;
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads PATH even when the profile prints its own output', async () => {
    const shell = fakeShell('echo "Welcome back!"; export PATH="/custom/bin:/usr/bin:/bin"');
    expect(await readShellPath(shell)).toBe('/custom/bin:/usr/bin:/bin');
  });

  it('gives up on a profile that hangs, even one ignoring SIGTERM', async () => {
    expect(await readShellPath(fakeShell("trap '' TERM; sleep 30"), 200)).toBeNull();
  });

  it('returns null when the shell does not exist', async () => {
    expect(await readShellPath(join(dir, 'missing'))).toBeNull();
  });

  it('puts the shell PATH first, then the inherited one, then common install locations', async () => {
    process.env.SHELL = fakeShell('export PATH="/custom/bin:/usr/bin"');
    process.env.PATH = '/usr/bin:/inherited/bin';
    initShellPath({ useShell: true });
    await shellPathReady();

    const entries = process.env.PATH.split(':');
    expect(entries.slice(0, 3)).toEqual(['/custom/bin', '/usr/bin', '/inherited/bin']);
    expect(entries).toContain(join(homedir(), '.local', 'bin'));
  });

  it('still adds the common install locations when the shell lookup fails', async () => {
    process.env.SHELL = join(dir, 'missing');
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
    initShellPath({ useShell: true });
    await shellPathReady();
    expect(process.env.PATH.split(':')).toContain(join(homedir(), '.local', 'bin'));
  });
});
