import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { resolveCommandPathMock, spawnMock, execFileMock, getAppPathMock } = vi.hoisted(() => ({
  resolveCommandPathMock: vi.fn(),
  spawnMock: vi.fn(),
  execFileMock: vi.fn(),
  getAppPathMock: vi.fn(),
}));
vi.mock('../tool-test-helpers.js', () => ({ resolveCommandPath: resolveCommandPathMock }));
vi.mock('electron', () => ({ app: { getAppPath: getAppPathMock } }));
vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: execFileMock }));
vi.mock('../../telemetry.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { acpAdapterInstallDir, findAcpAdapter, getLatestAdapterVersion, installAcpAdapter, isNewerVersion, resolveAcpAdapterBin } from '../acp-adapters.js';
import type { AcpPresetInfo } from '../agents.js';

/** A minimal fake child_process.ChildProcess: stdout/stderr emitters plus exit/error events. */
function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

type ExecFileCallback = (err: Error | null, result?: { stdout: string; stderr: string }) => void;

/** Makes every execFile call print `stdout`, or fail if it's an Error. */
function execFileReturns(stdout: string | Error) {
  execFileMock.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
    if (stdout instanceof Error) cb(stdout);
    else cb(null, { stdout, stderr: '' });
  });
}

/** Lays out `<root>/node_modules` as npm does, and returns the .bin path. */
function installFakeAdapter(root: string, npmPackage: string, bin: string, version: string): string {
  const pkgDir = join(root, 'node_modules', npmPackage);
  mkdirSync(join(pkgDir, 'dist'), { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: npmPackage, version }));
  writeFileSync(join(pkgDir, 'dist', 'index.js'), '');
  const binDir = join(root, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, bin);
  writeFileSync(binPath, '');
  return binPath;
}

const spec: AcpPresetInfo = { bin: 'claude-agent-acp', args: [], label: 'Claude Code', npmPackage: '@agentclientprotocol/claude-agent-acp' };

describe('resolveAcpAdapterBin', () => {
  let userDataPath: string;

  beforeEach(() => {
    resolveCommandPathMock.mockReset();
    userDataPath = mkdtempSync(join(tmpdir(), 'sg-acp-adapter-'));
  });

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true });
  });

  it('prefers a PATH-resolved binary over any on-demand install', async () => {
    resolveCommandPathMock.mockResolvedValue('/usr/local/bin/claude-agent-acp');
    expect(await resolveAcpAdapterBin(userDataPath, spec)).toBe('/usr/local/bin/claude-agent-acp');
  });

  it('falls back to a previously on-demand-installed copy when not on PATH', async () => {
    resolveCommandPathMock.mockResolvedValue(null);
    const binDir = join(acpAdapterInstallDir(userDataPath, spec.npmPackage!), 'node_modules', '.bin');
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, 'claude-agent-acp');
    writeFileSync(binPath, '#!/usr/bin/env node\n');

    expect(await resolveAcpAdapterBin(userDataPath, spec)).toBe(binPath);
  });

  it('returns null when neither PATH nor an on-demand install has it', async () => {
    resolveCommandPathMock.mockResolvedValue(null);
    expect(await resolveAcpAdapterBin(userDataPath, spec)).toBeNull();
  });

  it('returns null for a native preset with no npmPackage, even if a same-named install dir exists', async () => {
    resolveCommandPathMock.mockResolvedValue(null);
    const nativeSpec: AcpPresetInfo = { bin: 'gemini', args: ['--acp'], label: 'Gemini CLI' };
    expect(await resolveAcpAdapterBin(userDataPath, nativeSpec)).toBeNull();
  });
});

describe('findAcpAdapter', () => {
  const npmPackage = spec.npmPackage!;
  let userDataPath: string;
  let globalRoot: string;

  beforeEach(() => {
    resolveCommandPathMock.mockReset();
    execFileMock.mockReset();
    execFileReturns(new Error('no --version'));
    userDataPath = mkdtempSync(join(tmpdir(), 'sg-acp-find-'));
    globalRoot = mkdtempSync(join(tmpdir(), 'sg-acp-global-'));
  });

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true });
    rmSync(globalRoot, { recursive: true, force: true });
  });

  function installOwn(version: string): string {
    return installFakeAdapter(acpAdapterInstallDir(userDataPath, npmPackage), npmPackage, spec.bin, version);
  }

  it("uses SproutGit's own copy when it is newer than the one on PATH", async () => {
    resolveCommandPathMock.mockResolvedValue(installFakeAdapter(globalRoot, npmPackage, spec.bin, '0.119.0'));
    const own = installOwn('0.119.2');
    expect(await findAcpAdapter(userDataPath, spec)).toEqual({ binPath: own, version: '0.119.2' });
  });

  it.each(['0.119.2', '0.120.0'])("uses the copy on PATH (%s) when SproutGit's own is not newer", async version => {
    const onPath = installFakeAdapter(globalRoot, npmPackage, spec.bin, version);
    resolveCommandPathMock.mockResolvedValue(onPath);
    installOwn('0.119.2');
    expect(await findAcpAdapter(userDataPath, spec)).toEqual({ binPath: onPath, version });
  });

  it('keeps the copy on PATH when its version is unknown', async () => {
    const shim = join(globalRoot, 'claude-agent-acp');
    writeFileSync(shim, '');
    resolveCommandPathMock.mockResolvedValue(shim);
    installOwn('0.119.2');
    expect(await findAcpAdapter(userDataPath, spec)).toEqual({ binPath: shim, version: null });
  });

  it.each(['0.119.0\n', '@agentclientprotocol/claude-agent-acp 0.119.0\n'])('asks a version-manager shim for its version (%j)', async stdout => {
    const shim = join(globalRoot, 'claude-agent-acp');
    writeFileSync(shim, '');
    resolveCommandPathMock.mockResolvedValue(shim);
    execFileReturns(stdout);
    expect(await findAcpAdapter(userDataPath, spec)).toEqual({ binPath: shim, version: '0.119.0' });
  });
});

describe('isNewerVersion', () => {
  it('compares versions numerically, and treats an unknown version as nothing to update', () => {
    expect(isNewerVersion('0.119.10', '0.119.9')).toBe(true);
    expect(isNewerVersion('0.119.2', '0.119.2')).toBe(false);
    expect(isNewerVersion('0.119.2', '0.119.3-preview.15')).toBe(false);
    expect(isNewerVersion(null, '0.119.2')).toBe(false);
    expect(isNewerVersion('0.119.2', null)).toBe(false);
  });
});

// Each test uses its own package name, because answers are cached per package.
describe('getLatestAdapterVersion', () => {
  beforeEach(() => {
    resolveCommandPathMock.mockReset();
    resolveCommandPathMock.mockResolvedValue('/usr/local/bin/npm');
    execFileMock.mockReset();
  });

  it("asks npm for the latest version, and reuses the answer until told to check again", async () => {
    execFileReturns('1.0.0\n');
    expect(await getLatestAdapterVersion('pkg-cached')).toBe('1.0.0');
    expect(execFileMock.mock.calls[0]![1]).toEqual(expect.arrayContaining(['view', 'pkg-cached@latest', 'version']));

    execFileReturns('1.0.1\n');
    expect(await getLatestAdapterVersion('pkg-cached')).toBe('1.0.0');
    expect(await getLatestAdapterVersion('pkg-cached', true)).toBe('1.0.1');
  });

  it('returns null when npm fails, and tries again next time', async () => {
    execFileReturns(new Error('ENOTFOUND registry.npmjs.org'));
    expect(await getLatestAdapterVersion('pkg-offline')).toBeNull();
    execFileReturns('1.0.0\n');
    expect(await getLatestAdapterVersion('pkg-offline')).toBe('1.0.0');
  });

  it('returns null without npm', async () => {
    resolveCommandPathMock.mockResolvedValue(null);
    expect(await getLatestAdapterVersion('pkg-no-npm')).toBeNull();
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('installAcpAdapter', () => {
  let userDataPath: string;
  let appRoot: string;

  beforeEach(() => {
    resolveCommandPathMock.mockReset();
    spawnMock.mockReset();
    execFileMock.mockReset();
    execFileReturns(new Error('offline'));
    getAppPathMock.mockReset();
    userDataPath = mkdtempSync(join(tmpdir(), 'sg-acp-install-'));
    appRoot = mkdtempSync(join(tmpdir(), 'sg-acp-approot-'));
    getAppPathMock.mockReturnValue(appRoot);
  });

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
  });

  it('installs the latest version on npm', async () => {
    writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ dependencies: { 'pkg-install': '1.0.0' } }));
    resolveCommandPathMock.mockResolvedValue('/usr/local/bin/npm');
    execFileReturns('1.0.2\n');
    const child = fakeChild();
    spawnMock.mockReturnValue(child);

    const done = installAcpAdapter(userDataPath, 'pkg-install', () => undefined);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('exit', 0);
    await done;

    expect(spawnMock.mock.calls[0]![1]).toContain('pkg-install@1.0.2');
  });

  it("falls back to the version declared in the app's own package.json when npm can't say which is latest", async () => {
    writeFileSync(join(appRoot, 'package.json'), JSON.stringify({
      dependencies: { '@agentclientprotocol/claude-agent-acp': '^0.55.0' },
    }));
    resolveCommandPathMock.mockResolvedValue('/usr/local/bin/npm');
    const child = fakeChild();
    spawnMock.mockReturnValue(child);

    const done = installAcpAdapter(userDataPath, '@agentclientprotocol/claude-agent-acp', () => undefined);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('exit', 0);
    await done;

    const [, spawnArgs] = spawnMock.mock.calls[0]!;
    expect(spawnArgs).toContain('@agentclientprotocol/claude-agent-acp@^0.55.0');
  });

  it('falls back to an unpinned install when the package has no declared version (should not happen in practice)', async () => {
    writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ dependencies: {} }));
    resolveCommandPathMock.mockResolvedValue('/usr/local/bin/npm');
    const child = fakeChild();
    spawnMock.mockReturnValue(child);

    const done = installAcpAdapter(userDataPath, '@agentclientprotocol/codex-acp', () => undefined);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('exit', 0);
    await done;

    const [, spawnArgs] = spawnMock.mock.calls[0]!;
    expect(spawnArgs).toContain('@agentclientprotocol/codex-acp');
    expect(spawnArgs).not.toContain('@agentclientprotocol/codex-acp@undefined');
  });
});
