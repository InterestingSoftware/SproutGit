/**
 * On-demand installer for ACP adapter packages (Claude Code, Codex CLI) —
 * the presets in agents.ts whose ACP support ships as a separate npm
 * package rather than a flag on the CLI itself. These adapters bundle a
 * full compiled agent binary (hundreds of MB), so SproutGit does not ship
 * them in its own installer; instead it can fetch one into its own
 * userData directory on request, independent of the user's global npm/PATH
 * state.
 */
import { app } from 'electron';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gt, valid } from 'semver';
import type { AcpAdapterInstallEvent } from '@sproutgit/types';
import { log } from '../telemetry.js';
import { runCommand, spawnCommand } from '../run-command.js';
import { resolveCommandPath } from './tool-test-helpers.js';
import type { AcpPresetInfo } from './agents.js';

const VERSION_COMMAND_TIMEOUT_MS = 5_000;
const NPM_VIEW_TIMEOUT_MS = 15_000;
/** How long an answer from npm is reused, so opening Settings repeatedly doesn't ask every time. */
const LATEST_VERSION_TTL_MS = 60 * 60 * 1000;

/**
 * Reads the version range declared for `npmPackage` in the app's own
 * package.json `dependencies` — the version this build was tested against,
 * used when npm can't say which one is newest. `app.getAppPath()` resolves to
 * the directory containing package.json in both dev and packaged builds.
 */
function declaredAdapterVersion(npmPackage: string): string | null {
  try {
    const pkgJson = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    return pkgJson.dependencies?.[npmPackage] ?? null;
  } catch {
    return null;
  }
}

/** Directory SproutGit installs on-demand ACP adapters into, one subfolder per npm package. */
export function acpAdapterInstallDir(userDataPath: string, npmPackage: string): string {
  return join(userDataPath, 'acp-adapters', npmPackage.replace(/[^a-zA-Z0-9]/g, '_'));
}

function acpAdapterBinPath(userDataPath: string, npmPackage: string, bin: string): string {
  // On Windows npm also writes an extensionless script here, which only a Unix-style shell can run.
  const file = process.platform === 'win32' ? `${bin}.cmd` : bin;
  return join(acpAdapterInstallDir(userDataPath, npmPackage), 'node_modules', '.bin', file);
}

/** Reads `version` from a package.json, if it belongs to `npmPackage`. */
function readPackageVersion(packageJsonPath: string, npmPackage: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: string; version?: string };
    return pkg.name === npmPackage ? valid(pkg.version) : null;
  } catch {
    return null;
  }
}

/**
 * Version of the adapter at `binPath`, or `null` if it can't be read. Looks
 * for the package's own package.json first. Version managers and pnpm put a
 * shim on PATH that doesn't lead there, so those are asked with `--version`.
 */
async function readAdapterVersion(binPath: string, npmPackage: string): Promise<string | null> {
  const binDir = dirname(binPath);
  const candidates = [
    join(binDir, '..', npmPackage, 'package.json'), // node_modules/.bin/<bin>
    join(binDir, 'node_modules', npmPackage, 'package.json'), // npm's global folder on Windows
  ];
  try {
    // npm's global bin on macOS and Linux links to <package>/dist/index.js.
    candidates.unshift(join(dirname(realpathSync(binPath)), '..', 'package.json'));
  } catch {
    // not readable; the other candidates may still be
  }
  for (const candidate of candidates) {
    const version = readPackageVersion(candidate, npmPackage);
    if (version) return version;
  }
  try {
    const { stdout } = await runCommand(binPath, ['--version'], { timeoutMs: VERSION_COMMAND_TIMEOUT_MS });
    // codex-acp prints its package name before the version.
    return valid(stdout.trim().split(/\s+/).at(-1));
  } catch {
    return null;
  }
}

/** Whether `candidate` is a later version than `current`. False if either is unknown. */
export function isNewerVersion(candidate: string | null, current: string | null): boolean {
  return candidate !== null && current !== null && gt(candidate, current);
}

/**
 * Path of the adapter to spawn for an ACP preset that needs a separate
 * package, or `null` if it isn't installed. There can be two copies: one on
 * PATH (a manual global install, or `pnpm dev`'s script-injected
 * `node_modules/.bin`) and one SproutGit installed into its userData
 * directory. PATH wins unless SproutGit's copy is newer, so an update from
 * Settings takes effect without touching the user's global packages.
 */
export async function resolveAcpAdapterBin(userDataPath: string, spec: AcpPresetInfo): Promise<string | null> {
  const onPath = await resolveCommandPath(spec.bin);
  if (!spec.npmPackage) return onPath;
  const own = acpAdapterBinPath(userDataPath, spec.npmPackage, spec.bin);
  if (!existsSync(own)) return onPath;
  if (!onPath) return own;
  const [ownVersion, pathVersion] = await Promise.all([
    readAdapterVersion(own, spec.npmPackage),
    readAdapterVersion(onPath, spec.npmPackage),
  ]);
  return isNewerVersion(ownVersion, pathVersion) ? own : onPath;
}

/** The adapter resolveAcpAdapterBin() picks, with its version (`null` if it can't be read). */
export async function findAcpAdapter(
  userDataPath: string,
  spec: AcpPresetInfo,
): Promise<{ binPath: string; version: string | null } | null> {
  const binPath = await resolveAcpAdapterBin(userDataPath, spec);
  if (!binPath) return null;
  return { binPath, version: spec.npmPackage ? await readAdapterVersion(binPath, spec.npmPackage) : null };
}

const latestVersions = new Map<string, { version: string; checkedAt: number }>();

/**
 * The newest version of `npmPackage` on npm, or `null` if npm is missing or
 * can't be reached. Asks through the npm CLI, so the user's own registry and
 * proxy settings apply, as they do to the install itself.
 */
export async function getLatestAdapterVersion(npmPackage: string, force = false): Promise<string | null> {
  const cached = latestVersions.get(npmPackage);
  if (!force && cached && Date.now() - cached.checkedAt < LATEST_VERSION_TTL_MS) return cached.version;

  const npmBin = await resolveCommandPath('npm');
  if (!npmBin) return null;
  try {
    const { stdout } = await runCommand(
      npmBin,
      ['view', `${npmPackage}@latest`, 'version', '--fetch-retries=0', '--loglevel=error'],
      { timeoutMs: NPM_VIEW_TIMEOUT_MS },
    );
    const version = valid(stdout.trim());
    if (version) latestVersions.set(npmPackage, { version, checkedAt: Date.now() });
    return version;
  } catch (err) {
    log.warn(`[acp-adapters] couldn't check npm for ${npmPackage}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/** Error shown when an agent's ACP binary can't be found, with how to get it. */
export function acpBinMissingMessage(spec: AcpPresetInfo): string {
  if (!spec.npmPackage) return `Couldn't find "${spec.bin}" on this computer. Install it, or enter its full path in Settings → AI.`;
  return `SproutGit talks to ${spec.label} through a separate adapter, "${spec.bin}", which isn't installed. Click Install under the agent in Settings → AI, or run: npm install -g ${spec.npmPackage}`;
}

/**
 * Installs the newest version of an ACP adapter package into SproutGit's
 * userData directory, replacing any older copy there, via
 * `npm install --prefix`, which works without an existing package.json at
 * the target directory. Streams raw npm output as progress messages —
 * `npm install` doesn't report clean percentages, and raw output is still
 * useful for diagnosing a failed install.
 */
export async function installAcpAdapter(
  userDataPath: string,
  npmPackage: string,
  onProgress: (event: AcpAdapterInstallEvent) => void,
): Promise<void> {
  const dir = acpAdapterInstallDir(userDataPath, npmPackage);
  await mkdir(dir, { recursive: true });

  const npmBin = await resolveCommandPath('npm');
  if (!npmBin) {
    const message = 'npm was not found on PATH. Install Node.js (which includes npm) to enable one-click agent adapter installs.';
    onProgress({ npmPackage, status: 'error', message });
    throw new Error(message);
  }

  // The version the user was offered. New models only reach users through
  // new adapter versions, so this isn't held to the one in app/package.json.
  const version = (await getLatestAdapterVersion(npmPackage)) ?? declaredAdapterVersion(npmPackage);
  const packageSpec = version ? `${npmPackage}@${version}` : npmPackage;

  await new Promise<void>((resolve, reject) => {
    const child = spawnCommand(
      npmBin,
      ['install', packageSpec, '--prefix', dir, '--no-save', '--no-audit', '--no-fund', '--loglevel=error'],
    );
    child.stdin.on('error', () => undefined); // npm may exit without reading stdin
    child.stdin.end();

    let stderrBuf = '';
    child.stdout.on('data', d => onProgress({ npmPackage, status: 'progress', message: String(d).trim() }));
    child.stderr.on('data', d => { stderrBuf += String(d); });

    child.once('error', err => {
      onProgress({ npmPackage, status: 'error', message: err.message });
      reject(err);
    });
    child.once('exit', code => {
      if (code === 0) {
        onProgress({ npmPackage, status: 'done', message: 'Installed.' });
        resolve();
      } else {
        const message = stderrBuf.trim() || `npm install exited with code ${code}`;
        onProgress({ npmPackage, status: 'error', message });
        reject(new Error(message));
      }
    });
  });
}
