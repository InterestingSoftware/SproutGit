/**
 * Runs a roster agent over the Agent Client Protocol (ACP, see
 * https://agentclientprotocol.com) — the one way SproutGit's AI features
 * reach a model.
 *
 * - `spawnAcpAgent()` + `openAcpSession()` are the shared start-up steps. The
 *   Chat tab (chat.ts) uses them and keeps the process for a whole
 *   conversation.
 * - `runAgentPrompt()` is for features that need one answer to one prompt
 *   ("New from idea", commit messages): it starts the agent, runs a single
 *   turn, returns the text, and stops the process.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type NewSessionResponse,
  type StopReason,
} from '@agentclientprotocol/sdk';
import type { AgentRosterEntry } from '@sproutgit/types';
import { spawnCommand, stopCommand } from '../run-command.js';
import { getAcpLaunchSpecForAgent, resolveAcpLaunchEnv, type AcpPresetInfo } from './agents.js';
import { acpBinMissingMessage, resolveAcpAdapterBin } from './acp-adapters.js';
import { resolveCommandPath } from './tool-test-helpers.js';

/** How long to wait for the exit reason (stderr) after the connection drops, before reporting the connection error itself. */
const EXIT_REASON_GRACE_MS = 500;

/** ACP's error code for "Authentication required". */
const AUTH_REQUIRED_CODE = -32000;

export type AcpAgentProcess = {
  spec: AcpPresetInfo;
  child: ChildProcessWithoutNullStreams;
  stream: ReturnType<typeof ndJsonStream>;
  /** Rejects with the agent's stderr (or exit code) once the process fails to start or exits. Never resolves. */
  exited: Promise<never>;
};

/** Resolves and spawns `agent`'s ACP mode. The caller owns the returned process and must end it with stopCommand(). */
export async function spawnAcpAgent(agent: AgentRosterEntry, cwd: string, userDataPath: string): Promise<AcpAgentProcess> {
  const spec = getAcpLaunchSpecForAgent(agent);
  if (!spec) throw new Error('The configured agent does not support Agent Client Protocol (ACP) mode.');

  const resolvedBin = spec.npmPackage
    ? await resolveAcpAdapterBin(userDataPath, spec)
    : await resolveCommandPath(spec.bin);
  if (!resolvedBin) {
    throw new Error(acpBinMissingMessage(spec));
  }

  const launchEnv = await resolveAcpLaunchEnv(spec, agent.env);

  // spawn() itself can throw synchronously for a bad binary on some
  // platforms; that rejects this call like any other startup failure.
  const child = spawnCommand(resolvedBin, spec.args, { cwd, env: { ...process.env, ...launchEnv, ...agent.env } });

  let stderrBuf = '';
  child.stderr.on('data', d => { stderrBuf += String(d); });

  const exited = new Promise<never>((_, reject) => {
    child.once('error', err => reject(err));
    child.once('exit', code => reject(new Error(stderrBuf.trim() || `Agent exited with code ${code}`)));
  });
  exited.catch(() => undefined);

  return { spec, child, stream: ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)), exited };
}

/**
 * Completes the `initialize` / `session/new` handshake. Races it against the
 * process exiting (bad binary, missing auth, etc.) so a startup failure
 * surfaces as a clear rejection instead of a hang.
 */
export function openAcpSession(
  proc: AcpAgentProcess,
  connection: ClientConnection,
  cwd: string,
  meta?: Record<string, unknown>,
): Promise<NewSessionResponse> {
  return Promise.race([
    (async () => {
      await connection.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
      return connection.agent.request(methods.agent.session.new, { cwd, mcpServers: [], ...(meta ? { _meta: meta } : {}) });
    })(),
    proc.exited,
  ]);
}

/** Replaces ACP's "Authentication required" with what to do about it. Returns any other error unchanged. */
export function describeSignInError(agent: AgentRosterEntry, err: unknown): unknown {
  if (!(err instanceof RequestError) || err.code !== AUTH_REQUIRED_CODE) return err;
  return new Error(`${agent.name} isn't signed in. Run it in a terminal to sign in, then try again.`, { cause: err });
}

/** Why a turn ended early, or `null` if it completed normally. */
export function describeEarlyStop(stopReason: StopReason): string | null {
  switch (stopReason) {
    case 'cancelled':
      return 'Cancelled.';
    case 'max_tokens':
      return 'The agent stopped after reaching its maximum output length.';
    case 'max_turn_requests':
      return 'The agent stopped after reaching the maximum number of turn requests.';
    case 'refusal':
      return 'The agent declined to continue with this request.';
    default:
      return null;
  }
}

/**
 * Session options for a one-shot prompt. The prompt carries everything the
 * agent needs, so Claude Code gets no tools and leaves no transcript behind.
 * Other agents ignore this key; for them, and for any tool that asks first,
 * runAgentPrompt() turns down every permission request.
 */
const ONE_SHOT_CLAUDE_OPTIONS = { tools: [], persistSession: false };

/** Of the user's own arguments, only the model and effort apply here: others could hand tools back to the agent. */
export function oneShotSessionMeta({ claudeOptions }: AcpPresetInfo): Record<string, unknown> {
  const { model, effort } = claudeOptions ?? {};
  return { claudeCode: { options: { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...ONE_SHOT_CLAUDE_OPTIONS } } };
}

/** Asks `agent` a single question over ACP and returns the text of its answer. Rejects with a user-readable message on any failure. */
export async function runAgentPrompt(args: {
  agent: AgentRosterEntry;
  prompt: string;
  cwd: string;
  userDataPath: string;
  timeoutMs: number;
}): Promise<string> {
  const proc = await spawnAcpAgent(args.agent, args.cwd, args.userDataPath);

  let text = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const connection = client({ name: 'SproutGit' })
      .onNotification(methods.client.session.update, ({ params: { update } }) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') text += update.content.text;
      })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        const reject = params.options.find(o => o.kind === 'reject_once');
        return { outcome: reject ? { outcome: 'selected' as const, optionId: reject.optionId } : { outcome: 'cancelled' as const } };
      })
      .connect(proc.stream);

    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${args.timeoutMs / 1000}s.`)), args.timeoutMs);
    });

    const turn = (async () => {
      const { sessionId } = await openAcpSession(proc, connection, args.cwd, oneShotSessionMeta(proc.spec));
      return connection.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text: args.prompt }],
      });
    })();
    // When the agent dies, its connection closes slightly before the exit
    // event that carries the real reason, so give that a moment to win.
    const turnOrExitReason = turn.catch(async (err: unknown) => {
      await Promise.race([proc.exited, new Promise(resolve => { setTimeout(resolve, EXIT_REASON_GRACE_MS); })]);
      throw err;
    });

    const { stopReason } = await Promise.race([turnOrExitReason, proc.exited, timedOut]);
    const earlyStop = describeEarlyStop(stopReason);
    if (earlyStop) throw new Error(earlyStop);
    return text.trim();
  } catch (err) {
    throw describeSignInError(args.agent, err);
  } finally {
    clearTimeout(timer);
    stopCommand(proc.child);
  }
}
