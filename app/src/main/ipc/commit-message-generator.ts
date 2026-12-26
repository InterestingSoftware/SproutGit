/**
 * AI commit-message generation.
 *
 * Drafts a commit message from the staged diff, using either an agent from the
 * roster over ACP (see acp-agent.ts) or the user's own command. A command is
 * spawned with `execFile` (never through a shell) so there is no string
 * interpolation to sanitise.
 */
import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import { IPC } from '@sproutgit/types';
import type { CommitMessageGeneratorSettings, CommitMessageGenerateResult } from '@sproutgit/types';
import { getAgentRoster, resolveRosterAgent, type ConfigDb } from '@sproutgit/database';
import { getStagedDiff, getRecentCommitSubjects } from '@sproutgit/git';
import { handle } from './handle.js';
import { shellPathReady } from '../shell-path.js';
import { log } from '../telemetry.js';
import { describeSpawnError } from './tool-test-helpers.js';
import { getAcpLaunchSpecForAgent } from './agents.js';
import { runAgentPrompt } from './acp-agent.js';

const GENERATE_TIMEOUT_MS = 90_000;
const RECENT_COMMIT_COUNT = 10;

/**
 * Replaces `$SPROUTGIT_*` / `${SPROUTGIT_*}` tokens in a string with the
 * matching value from `env`. This lets preset prompts reference vars like
 * `$SPROUTGIT_RECENT_COMMITS` without needing a shell (args are never
 * shell-parsed, so plain env expansion would otherwise never happen).
 * Braces must be paired — `${SPROUTGIT_FOO` or `SPROUTGIT_FOO}` are left as-is.
 */
function substituteSproutgitVars(input: string, env: Record<string, string>): string {
  return input.replace(
    /\$\{(SPROUTGIT_[A-Z_]+)\}|\$(SPROUTGIT_[A-Z_]+)/g,
    (match, braced: string | undefined, bare: string | undefined) => {
      const name = braced ?? bare!;
      return Object.prototype.hasOwnProperty.call(env, name) ? env[name]! : match;
    }
  );
}

/** Coerces a `?` value to a string array, dropping anything that isn't one. */
function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

type GenerateArgs = {
  settings: CommitMessageGeneratorSettings;
  diff: string;
  recentSubjects: string[];
  worktreePath: string;
  /** Extra `SPROUTGIT_*` variables for the user's own command. */
  env?: Record<string, string>;
  timeoutMs: number;
};

function buildAgentPrompt(diff: string, recentSubjects: string[]): string {
  return [
    'Write a commit message for the staged diff below. Everything you need is in this message: do not use tools and do not change any files.',
    'Put the commit message, and nothing else, between <commit_message> and </commit_message>.',
    ...(recentSubjects.length > 0
      ? [`Match the style of the recent commit subjects in this repository:\n<recent_commits>\n${recentSubjects.join('\n')}\n</recent_commits>`]
      : []),
    `<staged_diff>\n${diff}\n</staged_diff>`,
  ].join('\n\n');
}

/** Takes the message out of its tags, since agents can add remarks or notices around it. Uses the whole answer if the agent left the tags out. */
function extractCommitMessage(answer: string): string {
  return (/<commit_message>([\s\S]*?)<\/commit_message>/.exec(answer)?.[1] ?? answer).trim();
}

async function generateWithAgent(
  { diff, recentSubjects, worktreePath, timeoutMs }: GenerateArgs,
  agentId: string | null,
  configDb: ConfigDb,
  userDataPath: string,
): Promise<CommitMessageGenerateResult> {
  const agent = resolveRosterAgent(getAgentRoster(configDb), agentId ?? undefined);
  if (!getAcpLaunchSpecForAgent(agent)) {
    return { error: `${agent.name} doesn't support the Agent Client Protocol (ACP), which this needs. Choose another agent or a custom command in Settings → AI → AI Commit Messages.` };
  }
  try {
    const answer = await runAgentPrompt({
      agent,
      prompt: buildAgentPrompt(diff, recentSubjects),
      cwd: worktreePath,
      userDataPath,
      timeoutMs,
    });
    const message = extractCommitMessage(answer);
    return message ? { message } : { error: `${agent.name} returned an empty answer.` };
  } catch (err) {
    log.error('[commitmsg:generate] agent failed', err);
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function generateWithCommand(
  { diff, recentSubjects, worktreePath, env, timeoutMs }: GenerateArgs,
  command: string,
  args: string[],
): Promise<CommitMessageGenerateResult> {
  const sproutgitEnv = { ...env, SPROUTGIT_RECENT_COMMITS: recentSubjects.join('\n') };
  const substitutedArgs = args.map(a => substituteSproutgitVars(a, sproutgitEnv));

  await shellPathReady();
  return new Promise(resolve => {
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile(
        command,
        substitutedArgs,
        {
          cwd: worktreePath,
          env: { ...process.env, ...sproutgitEnv },
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            log.error('[commitmsg:generate] generator failed', error, stderr);
            if (error.killed) {
              resolve({ error: `Generator timed out after ${timeoutMs / 1000}s.` });
              return;
            }
            resolve({ error: stderr.trim() || describeSpawnError(command, error) });
            return;
          }
          const message = stdout.trim();
          resolve(message ? { message } : { error: 'Generator produced no output.' });
        }
      );
    } catch (spawnErr) {
      log.error('[commitmsg:generate] failed to spawn generator', spawnErr);
      resolve({ error: describeSpawnError(command, spawnErr) });
      return;
    }
    // A generator that doesn't read stdin (or exits early) can break the
    // pipe; without a listener that 'error' event would crash the process.
    child.stdin?.on('error', () => { /* surfaced via the execFile callback's error/stderr */ });
    child.stdin?.write(diff);
    child.stdin?.end();
  });
}

/** Drafts a commit message for `diff` with whichever generator `settings` names. Shared with the Settings "Test" button (tool-test.ts). */
export function generateCommitMessage(args: GenerateArgs, configDb: ConfigDb, userDataPath: string): Promise<CommitMessageGenerateResult> {
  const { settings } = args;
  return settings.kind === 'command'
    ? generateWithCommand(args, settings.command.trim(), settings.args)
    : generateWithAgent(args, settings.agentId, configDb, userDataPath);
}

export function registerCommitMessageGeneratorHandlers(configDb: ConfigDb, userDataPath: string): void {
  handle(IPC.COMMITMSG_GENERATE, async (_e, args: {
    workspacePath: string;
    worktreePath: string;
    settings: CommitMessageGeneratorSettings;
  }): Promise<CommitMessageGenerateResult> => {
    const { settings } = args;
    if (settings.kind === 'command' && !settings.command.trim()) {
      return { error: 'No commit message generator configured. Choose an agent or enter a command in Settings.' };
    }

    const diff = await getStagedDiff(args.worktreePath);
    if (!diff.trim()) {
      return { error: 'No staged changes to generate a message for.' };
    }

    const recentSubjects = await getRecentCommitSubjects(args.worktreePath, RECENT_COMMIT_COUNT);

    const osName = process.platform === 'darwin' ? 'macos'
      : process.platform === 'win32' ? 'windows'
      : 'linux';

    return generateCommitMessage({
      settings,
      diff,
      recentSubjects,
      worktreePath: args.worktreePath,
      env: {
        SPROUTGIT_WORKSPACE: args.workspacePath,
        SPROUTGIT_WORKSPACE_NAME: basename(args.workspacePath),
        SPROUTGIT_ROOT_PATH: join(args.workspacePath, '.sproutgit', 'root'),
        SPROUTGIT_WORKTREES_PATH: join(args.workspacePath, '.sproutgit', 'worktrees'),
        SPROUTGIT_WORKTREE: args.worktreePath,
        SPROUTGIT_WORKTREE_NAME: basename(args.worktreePath),
        SPROUTGIT_OS: osName,
      },
      timeoutMs: GENERATE_TIMEOUT_MS,
    }, configDb, userDataPath);
  });
}
