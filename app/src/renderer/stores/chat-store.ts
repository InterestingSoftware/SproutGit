import { create } from 'zustand';
import { api } from '../api.js';
import type { ChatConfigOption, ChatPermissionRequest, ChatStreamEvent } from '@sproutgit/types';
import { applyTranscriptEvent, endTurn, formatElapsed, type TranscriptItem } from '../workspace/chat/transcript.js';

/**
 * One worktree's conversation with its agent. Kept here rather than in
 * ChatPanel so that it, and the agent, carry on while the panel isn't on
 * screen: on another tab, in another worktree, or in Settings.
 */
export type ChatConversation = {
  sessionId: string | null;
  /** The agent picked for this conversation, or null to use the default one. Fixed once it starts, even if the default changes. */
  agentId: string | null;
  items: TranscriptItem[];
  /** The message being written. */
  draft: string;
  /** When the current turn started, or null when the agent is idle. */
  busySince: number | null;
  /** When the user asked the current turn to stop, or null. */
  stoppedAt: number | null;
  error: string | null;
  /** A queue: an agent running tools in parallel can ask about several at once. */
  permissions: ChatPermissionRequest[];
  configOptions: ChatConfigOption[];
  /**
   * Changes whenever a session still starting up is no longer wanted, so its
   * late arrival is shut down instead of adopted.
   */
  startGeneration: number;
};

const EMPTY: ChatConversation = {
  sessionId: null,
  agentId: null,
  items: [],
  draft: '',
  busySince: null,
  stoppedAt: null,
  error: null,
  permissions: [],
  configOptions: [],
  startGeneration: 0,
};

const useChatStore = create<{ byWorktree: Record<string, ChatConversation> }>()(() => ({ byWorktree: {} }));

let nextId = 0;
let unsubscribe: (() => void) | null = null;

export function useChatConversation(worktreePath: string): ChatConversation {
  return useChatStore(s => s.byWorktree[worktreePath] ?? EMPTY);
}

function read(worktreePath: string): ChatConversation {
  return useChatStore.getState().byWorktree[worktreePath] ?? EMPTY;
}

function update(worktreePath: string, change: (chat: ChatConversation) => Partial<ChatConversation>): void {
  useChatStore.setState(s => {
    const chat = s.byWorktree[worktreePath] ?? EMPTY;
    return { byWorktree: { ...s.byWorktree, [worktreePath]: { ...chat, ...change(chat) } } };
  });
}

function newId(): string {
  return `local-${nextId++}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Starts listening to the main process, once, for every conversation in this window. */
function ensureSubscribed(): void {
  if (unsubscribe) return;
  const worktreeOf = (sessionId: string) =>
    Object.entries(useChatStore.getState().byWorktree).find(([, chat]) => chat.sessionId === sessionId)?.[0];

  const offStream = api.onChatStream(({ sessionId, event }) => {
    const worktreePath = worktreeOf(sessionId);
    if (worktreePath !== undefined) applyStreamEvent(worktreePath, event);
  });
  const offExit = api.onChatExit(({ sessionId }) => {
    const worktreePath = worktreeOf(sessionId);
    if (worktreePath === undefined) return;
    const { stoppedAt, busySince } = read(worktreePath);
    update(worktreePath, () => ({ sessionId: null, configOptions: [] }));
    if (stoppedAt !== null) finishTurn(worktreePath, 'The agent didn’t respond to Stop, so it was closed. Your next message starts a new conversation.');
    else if (busySince !== null) finishTurn(worktreePath, 'The agent closed before it finished. Your next message starts a new conversation.');
  });
  unsubscribe = () => { offStream(); offExit(); };
}

/** Ends the current turn, leaving `note` under it. */
function finishTurn(worktreePath: string, note: string | null): void {
  const now = Date.now();
  update(worktreePath, chat => {
    const ended = endTurn(chat.items, now, chat.stoppedAt ?? undefined);
    return {
      items: note ? [...ended, { type: 'note', id: newId(), text: note }] : ended,
      stoppedAt: null,
      busySince: null,
      permissions: [],
    };
  });
}

function applyStreamEvent(worktreePath: string, event: ChatStreamEvent): void {
  switch (event.type) {
    case 'permission_request':
      update(worktreePath, chat => ({
        permissions: [...chat.permissions, { requestId: event.requestId, toolUse: event.toolUse, options: event.options }],
      }));
      break;
    case 'config_options':
      update(worktreePath, () => ({ configOptions: event.options }));
      break;
    case 'result': {
      const elapsed = formatElapsed(Date.now() - (read(worktreePath).busySince ?? Date.now()));
      if (event.cancelled) finishTurn(worktreePath, `You stopped the agent after ${elapsed}. Send a message to carry on.`);
      else finishTurn(worktreePath, event.success ? `Finished in ${elapsed}` : null);
      if (!event.success) update(worktreePath, () => ({ error: event.summary || 'The agent reported an error.' }));
      break;
    }
    case 'error':
      finishTurn(worktreePath, null);
      update(worktreePath, () => ({ error: event.message }));
      break;
    default: {
      const now = Date.now();
      update(worktreePath, chat => ({ items: applyTranscriptEvent(chat.items, event, now) }));
    }
  }
}

export function setChatDraft(worktreePath: string, draft: string): void {
  update(worktreePath, () => ({ draft }));
}

/**
 * Hands the worktree's chat to another agent. A running one is closed, and
 * since the new one can't see what was said before, a note marks where it
 * takes over. Does nothing while a turn is running.
 */
export function setChatAgent(worktreePath: string, agent: { id: string; name: string }): void {
  const { busySince, sessionId, items } = read(worktreePath);
  if (busySince !== null) return;
  if (sessionId) void api.chatStop(sessionId).catch(() => undefined);
  update(worktreePath, () => ({
    agentId: agent.id,
    sessionId: null,
    configOptions: [],
    error: null,
    items: items.length > 0
      // Trying out several agents before writing leaves only the last one's note.
      ? [...items.filter((item, i) => i !== items.length - 1 || item.type !== 'note' || !item.agentSwitch),
          { type: 'note', id: newId(), text: `Switched to ${agent.name}. It starts a new conversation and can’t see the messages above.`, agentSwitch: true }]
      : items,
  }));
}

/** Sends `text` to the worktree's agent, starting `agentId` if none is running. Does nothing while a turn is running. */
export async function sendChatMessage(worktreePath: string, text: string, agentId: string): Promise<void> {
  const prompt = text.trim();
  const { busySince, sessionId, startGeneration } = read(worktreePath);
  if (!prompt || busySince !== null) return;
  ensureSubscribed();
  update(worktreePath, chat => ({
    error: null,
    ...(sessionId ? {} : { agentId }),
    items: [...chat.items, { type: 'user', id: newId(), text: prompt }],
    busySince: Date.now(),
  }));
  try {
    if (sessionId) {
      await api.chatSend({ sessionId, prompt });
      return;
    }
    const started = await api.chatStart({ worktreePath, initialPrompt: prompt, agentId });
    if (read(worktreePath).startGeneration !== startGeneration) {
      void api.chatStop(started.sessionId).catch(() => undefined);
      return;
    }
    update(worktreePath, () => ({ sessionId: started.sessionId, configOptions: started.configOptions }));
  } catch (err) {
    if (read(worktreePath).startGeneration !== startGeneration) return;
    finishTurn(worktreePath, null);
    update(worktreePath, () => ({ error: errorText(err) }));
  }
}

/** Asks the agent to end the current turn. The conversation stays open. */
export async function stopChatTurn(worktreePath: string): Promise<void> {
  const { busySince, stoppedAt, sessionId } = read(worktreePath);
  if (busySince === null || stoppedAt !== null) return;
  if (!sessionId) {
    // Still starting up: there's no turn to cancel yet, so drop the session when it arrives.
    update(worktreePath, chat => ({ startGeneration: chat.startGeneration + 1 }));
    finishTurn(worktreePath, 'You stopped the agent before it started.');
    return;
  }
  update(worktreePath, () => ({ stoppedAt: Date.now(), permissions: [] }));
  try {
    await api.chatCancel(sessionId);
  } catch (err) {
    update(worktreePath, () => ({ stoppedAt: null, error: errorText(err) }));
  }
}

export async function respondToChatPermission(worktreePath: string, requestId: string, optionId: string): Promise<void> {
  const { sessionId } = read(worktreePath);
  if (!sessionId) return;
  update(worktreePath, chat => ({ permissions: chat.permissions.filter(p => p.requestId !== requestId) }));
  try {
    await api.chatRespondPermission({ sessionId, requestId, optionId });
  } catch (err) {
    update(worktreePath, () => ({ error: errorText(err) }));
  }
}

export async function setChatConfigOption(worktreePath: string, configId: string, value: string | boolean): Promise<void> {
  const { sessionId } = read(worktreePath);
  if (!sessionId) return;
  try {
    const configOptions = await api.chatSetConfigOption({ sessionId, configId, value });
    update(worktreePath, () => ({ configOptions }));
  } catch (err) {
    update(worktreePath, () => ({ error: errorText(err) }));
  }
}

/** Forgets a worktree's conversation and closes its agent, for when the worktree is removed. */
export function closeChat(worktreePath: string): void {
  const chat = read(worktreePath);
  if (chat === EMPTY) return;
  if (chat.sessionId) void api.chatStop(chat.sessionId).catch(() => undefined);
  // Leaves an empty conversation, so a session still starting up sees the new generation.
  update(worktreePath, () => ({ ...EMPTY, startGeneration: chat.startGeneration + 1 }));
}

/** Closes every conversation, for when a different workspace opens. */
export function closeAllChats(): void {
  for (const worktreePath of Object.keys(useChatStore.getState().byWorktree)) closeChat(worktreePath);
}

/** Drops all state and listeners, so tests don't affect each other. */
export function resetChatStoreForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  useChatStore.setState({ byWorktree: {} });
}
