/**
 * Integrated AI agent mode — the "Chat" tab.
 *
 * Spawns the configured agent's Agent Client Protocol (ACP, see
 * https://agentclientprotocol.com) mode invocation — resolved per-preset by
 * `getAcpLaunchSpec()` in agents.ts, since the exact command differs per
 * agent (a CLI flag/subcommand for some, a wholly separate adapter binary
 * for others) — and connects to it with a `client()` app from
 * `@agentclientprotocol/sdk`. Unlike the old Claude-only stream-json
 * integration, the agent process is spawned once per chat session and kept
 * alive for the session's lifetime: `session/prompt` is called once per
 * turn on the same connection, rather than respawning a process per turn.
 *
 * The agent's `session/update` notifications and `session/request_permission`
 * requests are translated by chat-acp-events.ts into the normalized
 * `ChatStreamEvent`s pushed to the renderer as EVENT_CHAT_STREAM.
 */
import { BrowserWindow } from 'electron';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  client,
  methods,
  type ClientApp,
  type ClientConnection,
  type NewSessionResponse,
  type RequestPermissionOutcome,
  type RequestPermissionResponse,
  type SetSessionConfigOptionRequest,
  type StopReason,
} from '@agentclientprotocol/sdk';
import { IPC } from '@sproutgit/types';
import type { AgentRosterEntry, ChatConfigOption, ChatStreamEvent } from '@sproutgit/types';
import type { ConfigDb } from '@sproutgit/database';
import { getAgentRoster, resolveRosterAgent } from '@sproutgit/database';
import { canonicalize, isPathWithin } from '@sproutgit/paths';
import { handle } from './handle.js';
import { log } from '../telemetry.js';
import { stopCommand } from '../run-command.js';
import { attentionTracker } from './session-attention.js';
import { FINISHED_ENTRY_TTL_MS } from '../attention-tracker.js';
import { translateSessionUpdate, translatePermissionRequest, toChatConfigOptions, type TurnState } from './chat-acp-events.js';
import { getAcpLaunchSpecForAgent } from './agents.js';
import { describeEarlyStop, describeSignInError, openAcpSession, spawnAcpAgent, type AcpAgentProcess } from './acp-agent.js';

type ChatSession = {
  id: string;
  worktreePath: string;
  child: ChildProcessWithoutNullStreams;
  connection: ClientConnection;
  acpSessionId: string;
  turn: TurnState;
  pendingPermissions: Map<string, (outcome: RequestPermissionOutcome) => void>;
  /** True while a `session/prompt` call is in flight for this session. */
  busy: boolean;
  /** Set once the user stops the current turn; kills the agent if it doesn't stop by itself. */
  cancelTimer: ReturnType<typeof setTimeout> | null;
  /** Latest known set of agent-exposed session settings (model choice, etc.) — see ACP's `session/set_config_option`. */
  configOptions: ChatConfigOption[];
};

/** How long an agent gets to end a turn the user stopped before its process is killed. */
const CANCEL_GRACE_MS = 10_000;

/** How long an agent gets to start. Generous, because some download themselves on first run. */
const START_TIMEOUT_MS = 120_000;

const sessions = new Map<string, ChatSession>();
const sessionWindows = new Map<string, BrowserWindow>();

function send(win: BrowserWindow | undefined, sessionId: string, event: ChatStreamEvent): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send(IPC.EVENT_CHAT_STREAM, { sessionId, event });
}

function resultEventFromStopReason(stopReason: StopReason): ChatStreamEvent {
  if (stopReason === 'cancelled') return { type: 'result', success: true, summary: '', cancelled: true };
  const earlyStop = describeEarlyStop(stopReason);
  return { type: 'result', success: earlyStop === null, summary: earlyStop ?? '' };
}

/** Answers every open permission request with "cancelled", as ACP requires when a turn is cancelled. */
function cancelPendingPermissions(session: ChatSession): void {
  for (const resolve of session.pendingPermissions.values()) resolve({ outcome: 'cancelled' });
  session.pendingPermissions.clear();
}

/** Builds the ACP client app for a session, forwarding session updates and permission requests to the renderer. */
function createClientApp(getSession: () => ChatSession): ClientApp {
  return client({ name: 'SproutGit' })
    .onNotification(methods.client.session.update, ({ params: notification }) => {
      const session = getSession();
      const events = translateSessionUpdate(notification.update, session.turn);
      for (const event of events) {
        if (event.type === 'config_options') session.configOptions = event.options;
      }
      const win = sessionWindows.get(session.id);
      for (const event of events) send(win, session.id, event);
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => new Promise<RequestPermissionResponse>(resolve => {
      const session = getSession();
      if (session.cancelTimer) {
        resolve({ outcome: { outcome: 'cancelled' } });
        return;
      }
      const requestId = randomUUID();
      session.pendingPermissions.set(requestId, outcome => resolve({ outcome }));
      attentionTracker.setAwaitingPermission(session.id, 'chat', session.worktreePath);
      send(sessionWindows.get(session.id), session.id, translatePermissionRequest(requestId, params));
    }));
}

/** `openAcpSession()` with a time limit and a readable message for the usual ways it fails. */
async function openChatSession(agent: AgentRosterEntry, proc: AcpAgentProcess, connection: ClientConnection, worktreePath: string): Promise<NewSessionResponse> {
  const { claudeOptions } = proc.spec;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      openAcpSession(proc, connection, worktreePath, claudeOptions ? { claudeCode: { options: claudeOptions } } : undefined),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${agent.name} didn't start within ${START_TIMEOUT_MS / 1000} seconds.`)), START_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    throw describeSignInError(agent, err);
  } finally {
    clearTimeout(timer);
  }
}

/** Modes that never ask for permission. Where one isn't available, the chat runs in a stricter mode instead of failing. */
const UNRESTRICTED_MODES = ['bypassPermissions', 'agent-full-access'];

/**
 * Switches a new session to the mode its agent's arguments ask for
 * (`--permission-mode plan`). It goes through the agent's own mode setting, so
 * the menu in the Chat tab shows what applies.
 */
async function applyStartMode(session: ChatSession, startMode: string): Promise<void> {
  const mode = session.configOptions.find(o => o.kind === 'select' && o.category === 'mode');
  if (mode?.kind !== 'select' || !mode.values.some(v => v.id === startMode)) {
    if (UNRESTRICTED_MODES.includes(startMode)) return;
    throw new Error(`The agent's arguments ask for the "${startMode}" mode, which isn't available here. Change them in Settings → AI.`);
  }
  if (mode.currentValue === startMode) return;
  const response = await session.connection.agent.request(methods.agent.session.setConfigOption, {
    sessionId: session.acpSessionId,
    configId: mode.id,
    value: startMode,
  });
  session.configOptions = toChatConfigOptions(response.configOptions);
}

/** Starts the configured agent in ACP mode (see acp-agent.ts) and wires its lifecycle to the chat session. */
async function spawnAcpSession(agent: AgentRosterEntry, worktreePath: string, userDataPath: string): Promise<ChatSession> {
  const proc = await spawnAcpAgent(agent, worktreePath, userDataPath);
  const { child } = proc;
  const connection = createClientApp(() => session).connect(proc.stream);

  const session: ChatSession = {
    id: randomUUID(),
    worktreePath,
    child,
    connection,
    acpSessionId: '',
    turn: { messageId: null, messageIdSeq: { current: 0 } },
    pendingPermissions: new Map(),
    busy: false,
    cancelTimer: null,
    configOptions: [],
  };

  child.on('exit', code => {
    if (!sessions.has(session.id)) return; // Never got as far as a session, or already stopped.
    const win = sessionWindows.get(session.id);
    if (win && !win.isDestroyed()) win.webContents.send(IPC.EVENT_CHAT_EXIT, { sessionId: session.id, exitCode: code ?? -1 });
    if (code === 0 || code === null) attentionTracker.setFinished(session.id, 'chat', session.worktreePath);
    else attentionTracker.setFailed(session.id, 'chat', session.worktreePath);
    attentionTracker.scheduleRemoval(session.id, FINISHED_ENTRY_TTL_MS);
    sessions.delete(session.id);
    sessionWindows.delete(session.id);
  });

  try {
    const opened = await openChatSession(agent, proc, connection, worktreePath);
    session.acpSessionId = opened.sessionId;
    session.configOptions = toChatConfigOptions(opened.configOptions);
    if (proc.spec.startMode) await applyStartMode(session, proc.spec.startMode);
  } catch (err) {
    // Nothing else holds on to this process yet, so it would keep running unseen.
    stopCommand(child);
    throw err;
  }
  return session;
}

async function runTurn(session: ChatSession, prompt: string): Promise<void> {
  session.turn = { messageId: null, messageIdSeq: session.turn.messageIdSeq };
  session.busy = true;
  attentionTracker.setWorking(session.id, 'chat', session.worktreePath);
  const win = () => sessionWindows.get(session.id);
  try {
    const response = await session.connection.agent.request(methods.agent.session.prompt, {
      sessionId: session.acpSessionId,
      prompt: [{ type: 'text', text: prompt }],
    });
    if (session.turn.messageId) send(win(), session.id, { type: 'assistant_message_end', messageId: session.turn.messageId });
    send(win(), session.id, resultEventFromStopReason(response.stopReason));
  } catch (err) {
    if (session.turn.messageId) send(win(), session.id, { type: 'assistant_message_end', messageId: session.turn.messageId });
    // Some agents end a cancelled turn with an error instead of the "cancelled" stop reason.
    if (session.cancelTimer) {
      send(win(), session.id, resultEventFromStopReason('cancelled'));
      return;
    }
    log.error('[chat] turn failed', err);
    send(win(), session.id, { type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    session.busy = false;
    if (session.cancelTimer) clearTimeout(session.cancelTimer);
    session.cancelTimer = null;
    // The child process may have already exited mid-turn (attentionTracker
    // entry removed by the 'exit' handler) — don't resurrect a stale
    // awaiting-input entry for a session that's already gone.
    if (sessions.has(session.id)) attentionTracker.setAwaitingInput(session.id, 'chat', session.worktreePath);
  }
}

function stopChatSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (session) {
    cancelPendingPermissions(session);
    if (session.acpSessionId) void session.connection.agent.notify(methods.agent.session.cancel, { sessionId: session.acpSessionId }).catch(() => undefined);
    stopCommand(session.child);
  }
  attentionTracker.remove(sessionId);
  sessions.delete(sessionId);
  sessionWindows.delete(sessionId);
}

/** Stops every chat agent working in `path` or below it, for when that folder is about to go away. */
export function stopChatsUnder(path: string): void {
  const root = canonicalize(path);
  for (const session of [...sessions.values()]) {
    if (!isPathWithin(canonicalize(session.worktreePath), root)) continue;
    const win = sessionWindows.get(session.id);
    if (win && !win.isDestroyed()) win.webContents.send(IPC.EVENT_CHAT_EXIT, { sessionId: session.id, exitCode: -1 });
    stopChatSession(session.id);
  }
}

export function registerChatHandlers(configDb: ConfigDb, userDataPath: string): void {
  handle(IPC.CHAT_START, async (_e, args: { worktreePath: string; initialPrompt?: string; agentId?: string }) => {
    const roster = getAgentRoster(configDb);
    const agent = resolveRosterAgent(roster, args.agentId);
    if (!getAcpLaunchSpecForAgent(agent)) {
      throw new Error('The configured agent does not support Integrated (ACP) mode — use Terminal mode instead.');
    }
    if (agent.mode !== 'integrated') {
      throw new Error('Integrated mode is not enabled for the configured agent. Switch to Integrated mode in Settings → AI.');
    }

    const session = await spawnAcpSession(agent, args.worktreePath, userDataPath);
    sessions.set(session.id, session);
    const win = BrowserWindow.fromWebContents(_e.sender);
    if (win) {
      sessionWindows.set(session.id, win);
      win.once('closed', () => stopChatSession(session.id));
    }
    attentionTracker.setAwaitingInput(session.id, 'chat', session.worktreePath);

    if (args.initialPrompt) void runTurn(session, args.initialPrompt);
    return { sessionId: session.id, configOptions: session.configOptions };
  });

  handle(IPC.CHAT_SEND, (_e, args: { sessionId: string; prompt: string }) => {
    const session = sessions.get(args.sessionId);
    if (!session) throw new Error(`No chat session found for id "${args.sessionId}".`);
    if (session.busy) throw new Error('The agent is still responding to the previous message.');
    void runTurn(session, args.prompt);
  });

  handle(IPC.CHAT_SET_CONFIG_OPTION, async (_e, args: { sessionId: string; configId: string; value: string | boolean }) => {
    const session = sessions.get(args.sessionId);
    if (!session) throw new Error(`No chat session found for id "${args.sessionId}".`);
    const request: SetSessionConfigOptionRequest = typeof args.value === 'boolean'
      ? { sessionId: session.acpSessionId, configId: args.configId, value: args.value, type: 'boolean' as const }
      : { sessionId: session.acpSessionId, configId: args.configId, value: args.value };
    const response = await session.connection.agent.request(methods.agent.session.setConfigOption, request);
    session.configOptions = toChatConfigOptions(response.configOptions);
    return session.configOptions;
  });

  handle(IPC.CHAT_RESPOND_PERMISSION, (_e, args: { sessionId: string; requestId: string; optionId: string }) => {
    const session = sessions.get(args.sessionId);
    if (!session) throw new Error(`No chat session found for id "${args.sessionId}".`);
    const resolve = session.pendingPermissions.get(args.requestId);
    if (!resolve) throw new Error(`No pending permission request "${args.requestId}" for this session.`);
    session.pendingPermissions.delete(args.requestId);
    attentionTracker.setWorking(session.id, 'chat', session.worktreePath);
    resolve({ outcome: 'selected', optionId: args.optionId });
  });

  handle(IPC.CHAT_CANCEL, (_e, sessionId: string) => {
    const session = sessions.get(sessionId);
    if (!session?.busy || session.cancelTimer) return;
    session.cancelTimer = setTimeout(() => {
      log.warn('[chat] agent did not stop when asked; ending its process');
      stopCommand(session.child);
    }, CANCEL_GRACE_MS);
    cancelPendingPermissions(session);
    void session.connection.agent.notify(methods.agent.session.cancel, { sessionId: session.acpSessionId }).catch(() => undefined);
  });

  handle(IPC.CHAT_STOP, (_e, sessionId: string) => stopChatSession(sessionId));
}
