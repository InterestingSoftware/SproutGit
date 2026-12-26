import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, Square } from 'lucide-react';
import { api } from '../api.js';
import type { ChatConfigOption, ChatPermissionRequest, ChatStreamEvent } from '@sproutgit/types';
import { ChatSettings } from './chat/ChatSettings.js';
import { ChatText } from './chat/ChatText.js';
import { ToolDetails, ToolSteps } from './chat/ToolSteps.js';
import { applyTranscriptEvent, endTurn, formatElapsed, withKnownDetails, type TranscriptItem } from './chat/transcript.js';

type Props = {
  worktreePath: string;
  /** Sent automatically once, as if the user had typed and submitted it, the first time this panel mounts for `worktreePath` — used to kick off boilerplate scaffolding right after a new project is created. */
  autoPrompt?: string;
};

/** Distance from the bottom, in px, within which new content keeps the transcript scrolled to the end. */
const STICK_TO_BOTTOM_PX = 40;

/**
 * Integrated AI agent chat — spawns the configured agent's Agent Client
 * Protocol (ACP) mode and renders the translated session updates: the
 * agent's prose, its tool calls as one-line rows that fold away once done,
 * permission requests above the message box, and a Stop button while a turn
 * is running.
 */
export function ChatPanel({ worktreePath, autoPrompt }: Props) {
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [prompt, setPrompt] = useState('');
  /** When the current turn started, or null when the agent is idle. */
  const [busySince, setBusySince] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A queue: an agent running tools in parallel can ask about several at once.
  const [permissions, setPermissions] = useState<ChatPermissionRequest[]>([]);
  const [configOptions, setConfigOptions] = useState<ChatConfigOption[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const sessionIdRef = useRef<string | null>(null);
  const busySinceRef = useRef<number | null>(null);
  const stoppedAtRef = useRef<number | null>(null);
  const nextIdRef = useRef(0);
  // Bumped whenever a session still starting up is no longer wanted, so its
  // late arrival is shut down instead of adopted.
  const startGenerationRef = useRef(0);
  const mountedRef = useRef(false);
  const worktreePathRef = useRef(worktreePath);
  // Tracks the worktreePath an autoPrompt has already been sent for, so it
  // fires exactly once per worktree — not on every render where autoPrompt
  // happens to be truthy, and not again if the user switches away and back.
  const autoPromptSentForRef = useRef<string | null>(null);

  const busy = busySince !== null;
  const permission = permissions[0];

  function setTurnStart(at: number | null) {
    busySinceRef.current = at;
    setBusySince(at);
  }

  useEffect(() => {
    mountedRef.current = true;
    // A Chat panel is scoped to one worktree — reset it when that changes.
    if (worktreePathRef.current !== worktreePath) {
      worktreePathRef.current = worktreePath;
      startGenerationRef.current++;
      stoppedAtRef.current = null;
      atBottomRef.current = true;
      setItems([]);
      setStopping(false);
      setError(null);
      setPermissions([]);
      setConfigOptions([]);
      // A message could have been in flight when the user switched worktrees —
      // without this, the turn stays "running" and blocks every send (including
      // an autoPrompt) in the worktree just switched to.
      setTurnStart(null);
    }
    return () => {
      mountedRef.current = false;
      if (sessionIdRef.current) void api.chatStop(sessionIdRef.current).catch(() => undefined);
      sessionIdRef.current = null;
    };
  }, [worktreePath]);

  useEffect(() => {
    // autoPrompt can arrive as a prop update after this panel has already
    // mounted (e.g. the parent sets it in its own effect, which — since
    // child effects run before parent effects — fires after this component's
    // first render for a fresh worktree) — so this can't be a mount-only
    // effect keyed just on worktreePath; it must react to autoPrompt itself.
    if (!autoPrompt) return;
    if (autoPromptSentForRef.current === worktreePath) return;
    autoPromptSentForRef.current = worktreePath;
    void send(autoPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPrompt, worktreePath]);

  useEffect(() => {
    const offStream = api.onChatStream(({ sessionId: sid, event }) => {
      if (sid !== sessionIdRef.current) return;
      applyStreamEvent(event);
    });
    const offExit = api.onChatExit(({ sessionId: sid }) => {
      if (sid !== sessionIdRef.current) return;
      sessionIdRef.current = null;
      if (stoppedAtRef.current !== null) finishTurn('The agent didn’t respond to Stop, so it was closed. Your next message starts a new conversation.');
      else if (busySinceRef.current !== null) finishTurn('The agent closed before it finished. Your next message starts a new conversation.');
      setConfigOptions([]);
    });
    return () => { offStream(); offExit(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (atBottomRef.current) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [items, error, permission]);

  function newId(): string {
    return `local-${nextIdRef.current++}`;
  }

  /** Ends the current turn, leaving `note` under it. */
  function finishTurn(note: string | null) {
    const now = Date.now();
    const stoppedAt = stoppedAtRef.current ?? undefined;
    const id = newId();
    setItems(prev => {
      const ended = endTurn(prev, now, stoppedAt);
      return note ? [...ended, { type: 'note', id, text: note }] : ended;
    });
    stoppedAtRef.current = null;
    setStopping(false);
    setTurnStart(null);
    setPermissions([]);
  }

  function elapsed(): string {
    return formatElapsed(Date.now() - (busySinceRef.current ?? Date.now()));
  }

  function applyStreamEvent(event: ChatStreamEvent) {
    switch (event.type) {
      case 'permission_request':
        setPermissions(prev => [...prev, { requestId: event.requestId, toolUse: event.toolUse, options: event.options }]);
        break;
      case 'config_options':
        setConfigOptions(event.options);
        break;
      case 'result':
        if (event.cancelled) finishTurn(`You stopped the agent after ${elapsed()}. Send a message to carry on.`);
        else finishTurn(event.success ? `Finished in ${elapsed()}` : null);
        if (!event.success) setError(event.summary || 'The agent reported an error.');
        break;
      case 'error':
        finishTurn(null);
        setError(event.message);
        break;
      default: {
        const now = Date.now();
        setItems(prev => applyTranscriptEvent(prev, event, now));
      }
    }
  }

  async function respondToPermission(optionId: string) {
    if (!permission || !sessionIdRef.current) return;
    const { requestId } = permission;
    setPermissions(prev => prev.filter(p => p.requestId !== requestId));
    try {
      await api.chatRespondPermission({ sessionId: sessionIdRef.current, requestId, optionId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function send(overrideText?: string) {
    const trimmed = (overrideText ?? prompt).trim();
    if (!trimmed || busySinceRef.current !== null) return;
    const generation = startGenerationRef.current;
    setError(null);
    if (overrideText === undefined) setPrompt('');
    const id = newId();
    atBottomRef.current = true;
    setItems(prev => [...prev, { type: 'user', id, text: trimmed }]);
    setTurnStart(Date.now());
    try {
      if (!sessionIdRef.current) {
        const { sessionId, configOptions: initialConfigOptions } = await api.chatStart({ worktreePath, initialPrompt: trimmed });
        if (generation !== startGenerationRef.current || !mountedRef.current) {
          void api.chatStop(sessionId).catch(() => undefined);
          return;
        }
        sessionIdRef.current = sessionId;
        setConfigOptions(initialConfigOptions);
      } else {
        await api.chatSend({ sessionId: sessionIdRef.current, prompt: trimmed });
      }
    } catch (err) {
      if (generation !== startGenerationRef.current) return;
      finishTurn(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function stop() {
    if (busySinceRef.current === null || stoppedAtRef.current !== null) return;
    if (!sessionIdRef.current) {
      // Still starting up: there's no turn to cancel yet, so drop the session when it arrives.
      startGenerationRef.current++;
      finishTurn('You stopped the agent before it started.');
      return;
    }
    stoppedAtRef.current = Date.now();
    setStopping(true);
    setPermissions([]);
    try {
      await api.chatCancel(sessionIdRef.current);
    } catch (err) {
      stoppedAtRef.current = null;
      setStopping(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function setConfigOption(configId: string, value: string | boolean) {
    if (!sessionIdRef.current) return;
    try {
      const updated = await api.chatSetConfigOption({ sessionId: sessionIdRef.current, configId, value });
      setConfigOptions(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="relative flex h-full flex-col" data-testid="chat-panel">
      <div
        ref={scrollRef}
        onScroll={e => {
          const el = e.currentTarget;
          atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_TO_BOTTOM_PX;
        }}
        className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 pt-4 pb-3"
      >
        {items.length === 0 && (
          <div className="flex h-full items-center justify-center text-center">
            <div className="max-w-sm space-y-2">
              <Bot size={24} className="mx-auto text-(--sg-text-faint)" />
              <p className="text-xs text-(--sg-text-dim)">
                Chat with your configured AI agent. It works in this worktree, and you can stop it at any time.
              </p>
            </div>
          </div>
        )}
        {items.map(item => <TranscriptEntry key={item.id} item={item} worktreePath={worktreePath} awaitingId={permission?.toolUse.id} />)}
        {busySince !== null && <WorkingStatus since={busySince} label={stopping ? 'Stopping…' : permission ? 'Waiting for you' : null} />}
        {error && (
          <div className="rounded-lg border border-(--sg-danger)/30 bg-(--sg-danger)/8 px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere text-(--sg-danger)" data-testid="chat-error">
            {error}
          </div>
        )}
      </div>

      <div className="flex max-h-[75%] shrink-0 flex-col gap-2 px-4 pt-1 pb-3.5">
        {permission && (
          <PermissionRequestCard
            key={permission.requestId}
            request={{ ...permission, toolUse: withKnownDetails(permission.toolUse, items) }}
            worktreePath={worktreePath}
            onRespond={optionId => void respondToPermission(optionId)}
          />
        )}
        <div className="shrink-0 rounded-xl border border-(--sg-input-border) bg-(--sg-input-bg) focus-within:border-(--sg-input-focus)">
          <textarea
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            aria-label="Message the agent"
            placeholder={busy ? 'Write your next message…' : 'Message the agent…'}
            className="block w-full resize-none border-none bg-transparent px-3.5 pt-2.5 pb-1 text-[13px] text-(--sg-text) outline-none"
            data-testid="input-chat-prompt"
          />
          <div className="flex items-center gap-2 pr-2 pb-2 pl-1.5">
            {configOptions.length > 0
              ? <ChatSettings options={configOptions} onChange={(configId, value) => void setConfigOption(configId, value)} />
              : <div className="flex-1" />}
            {busy ? (
              <button
                type="button"
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-(--sg-danger) bg-transparent px-3 text-xs font-semibold text-(--sg-danger) hover:bg-(--sg-danger)/10 disabled:cursor-default disabled:opacity-60"
                onClick={() => void stop()}
                disabled={stopping}
                data-testid="btn-chat-stop"
              >
                <Square size={10} fill="currentColor" />
                {stopping ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button
                type="button"
                className="min-h-8 shrink-0 cursor-pointer rounded-lg border-none bg-(--sg-primary) px-3.5 text-xs font-semibold text-white hover:bg-(--sg-primary-hover) disabled:cursor-default disabled:opacity-50"
                onClick={() => void send()}
                disabled={!prompt.trim()}
                data-testid="btn-chat-send"
              >
                Send
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TranscriptEntry({ item, worktreePath, awaitingId }: { item: TranscriptItem; worktreePath: string; awaitingId: string | undefined }) {
  if (item.type === 'user') return <UserMessage text={item.text} />;
  if (item.type === 'note') return <div className="text-xs text-(--sg-text-dim)" data-testid="chat-note">{item.text}</div>;
  return (
    <div className="space-y-3" data-testid="chat-message" data-role="assistant">
      {item.parts.map((part, i) => part.type === 'text'
        ? <ChatText key={i} text={part.text} />
        : <ToolSteps key={i} steps={part.steps} live={item.streaming && i === item.parts.length - 1} worktreePath={worktreePath} awaitingId={awaitingId} />)}
    </div>
  );
}

/** Prompts past this size start shortened, so a long one doesn't fill the panel. */
function isLongMessage(text: string): boolean {
  return text.length > 280 || text.split('\n').length > 4;
}

function UserMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = isLongMessage(text);
  return (
    <div className="flex justify-end" data-testid="chat-message" data-role="user">
      <div className="max-w-[82%] rounded-xl bg-(--sg-surface-raised) px-3.5 py-2 text-[13px] leading-relaxed text-(--sg-text)">
        <div className={`whitespace-pre-wrap wrap-anywhere ${long && !expanded ? 'line-clamp-3' : ''}`}>{text}</div>
        {long && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(e => !e)}
            className="mt-1 cursor-pointer border-none bg-transparent p-0 text-xs font-semibold text-(--sg-text-dim) hover:text-(--sg-text)"
          >
            {expanded ? 'Show less' : 'Show full message'}
          </button>
        )}
      </div>
    </div>
  );
}

function WorkingStatus({ since, label }: { since: number; label: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center gap-2 text-xs text-(--sg-text-dim)" data-testid="chat-status">
      {!label && <span aria-hidden className="size-[7px] animate-pulse rounded-full bg-(--sg-primary) motion-reduce:animate-none" />}
      {label ?? `Working for ${formatElapsed(now - since)}`}
    </div>
  );
}

function permissionQuestion({ toolUse }: ChatPermissionRequest): string {
  if (toolUse.command !== undefined) return 'Run this command?';
  if (toolUse.diffs) return toolUse.diffs.length === 1 ? 'Make this change?' : 'Make these changes?';
  return 'Allow this?';
}

function PermissionRequestCard({ request, worktreePath, onRespond }: {
  request: ChatPermissionRequest;
  worktreePath: string;
  onRespond: (optionId: string) => void;
}) {
  const firstAllow = request.options.find(o => o.kind === 'allow_once') ?? request.options.find(o => o.kind === 'allow_always');
  return (
    <div className="flex min-h-0 flex-col gap-2.5 rounded-xl border border-(--sg-warning) bg-(--sg-surface) px-3.5 py-3" data-testid="chat-permission-request">
      <div className="shrink-0 text-[13px] font-semibold text-(--sg-text)">{permissionQuestion(request)}</div>
      {request.toolUse.command === undefined && <div className="shrink-0 text-xs wrap-anywhere text-(--sg-text)">{request.toolUse.title}</div>}
      <div className="min-h-0 overflow-y-auto rounded-md">
        <ToolDetails toolUse={request.toolUse} worktreePath={worktreePath} />
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {request.options.map(option => (
          <button
            key={option.id}
            type="button"
            className={`min-h-8 cursor-pointer rounded-md px-3.5 text-xs font-semibold ${
              option === firstAllow
                ? 'border-none bg-(--sg-primary) text-white hover:bg-(--sg-primary-hover)'
                : `border border-(--sg-border) bg-transparent hover:bg-(--sg-surface-raised) ${option.kind.startsWith('reject') ? 'text-(--sg-danger)' : 'text-(--sg-text)'}`
            }`}
            onClick={() => onRespond(option.id)}
            data-testid="btn-chat-permission-option"
          >
            {option.name}
          </button>
        ))}
      </div>
    </div>
  );
}
