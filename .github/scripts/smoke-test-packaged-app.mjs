// Launches the packaged app and fails unless its window loads. The E2E suite
// runs the unpackaged build, so it can't catch a crash that only happens when
// dependencies are loaded from app.asar.
// Usage: node smoke-test-packaged-app.mjs <electron-builder output directory>
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TIMEOUT_MS = 90_000;
// Logged when the home screen asks the main process for recent workspaces, so
// it proves that both processes started.
const READY = 'listRecentWorkspaces';
const CRASHED = 'A JavaScript error occurred in the main process';

const outDir = resolve(process.argv[2] ?? 'app/dist-electron');
// Prefer the build for this machine. The macOS runner builds both.
const suffixes = process.arch === 'arm64' ? ['-arm64', ''] : ['', '-arm64'];
const paths = {
  darwin: suffix => `mac${suffix}/SproutGit.app/Contents/MacOS/SproutGit`,
  win32: suffix => `win${suffix}-unpacked/SproutGit.exe`,
  linux: suffix => `linux${suffix}-unpacked/SproutGit`,
};
const binary = suffixes.map(suffix => join(outDir, paths[process.platform](suffix))).find(existsSync);

if (!binary) {
  console.error(`::error::No packaged app found in ${outDir}`);
  process.exit(1);
}

// E2E mode writes its log to the temp folder. A fresh one keeps it separate.
const temp = mkdtempSync(join(tmpdir(), 'sg-smoke-'));
const logFile = join(temp, 'sg-e2e-latest.log');
let output = '';
const app = spawn(binary, ['--sproutgit-e2e', '--no-sandbox', '--disable-gpu'], {
  env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stdout.on('data', chunk => (output += chunk));
app.stderr.on('data', chunk => (output += chunk));

const started = Date.now();
const timer = setInterval(() => {
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  if (output.includes(CRASHED)) finish('The packaged app crashed at launch', log);
  else if (log.includes(READY)) finish(null, log);
  else if (Date.now() - started > TIMEOUT_MS) finish(`The packaged app did not load within ${TIMEOUT_MS / 1000}s`, log);
}, 500);
app.on('error', error => finish(`The packaged app could not be started: ${error.message}`, ''));
app.on('exit', code => finish(`The packaged app exited early with code ${code}`, ''));

function finish(failure, log) {
  clearInterval(timer);
  app.removeAllListeners('exit');
  app.kill('SIGKILL');
  if (failure) {
    console.error(`${output}\n${log}\n::error::${failure}`);
    process.exit(1);
  }
  console.log(`The packaged app started: ${binary}`);
  process.exit(0);
}
