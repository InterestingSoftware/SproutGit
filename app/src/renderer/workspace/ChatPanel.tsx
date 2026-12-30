import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, Square } from 'lucide-react';
import { useContextMenu } from '@sproutgit/ui';
import type { ChatPermissionRequest } from '@sproutgit/types';
import {
  respondToChatPermission,
  sendChatMessage,
  setChatAgent,
  setChatConfigOption,
  setChatDraft,
  stopChatTurn,
  useChatConversation,
} from '../stores/chat-store.js';
import { ChatSettings } from './chat/ChatSettings.js';
import { ChatText } from './chat/ChatText.js';
import { ToolDetails, ToolSteps } from './chat/ToolSteps.js';
import { formatElapsed, withKnownDetails, type TranscriptItem } from './chat/transcript.js';

type ChatAgent = { id: string; name: string };

type Props = {
  worktreePath: string;
  /** Agents the user can chat with, the default one first. Never empty. */
  agents: ChatAgent[];
};

/** Distance from the bottom, in px, within which new content keeps the transcript scrolled to the end. */
const STICK_TO_BOTTOM_PX = 40;

/**
 * Integrated AI agent chat — shows a worktree's conversation with one of the
 * configured agents (see chat-store.ts, which owns it): the agent's prose, its
 * tool calls as one-line rows that fold away once done, permission requests
 * above the message box, and a Stop button while a turn is running.
 */
export function ChatPanel({ worktreePath, agents }: Props) {
  const { sessionId, agentId, items, draft, busySince, stoppedAt, error, permissions, configOptions } = useChatConversation(worktreePath);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  const busy = busySince !== null;
  const stopping = stoppedAt !== null;
  const permission = permissions[0];
  const picked = agents.find(a => a.id === agentId);
  const agent = picked ?? agents[0]!;
  // A chat carries on when its agent is removed in Settings, or set to Terminal mode.
  const agentName = !picked && agentId && sessionId ? 'Removed agent' : agent.name;

  // Must stay above the scrolling effect: a conversation opens at its end.
  useLayoutEffect(() => { atBottomRef.current = true; }, [worktreePath]);

  useLayoutEffect(() => {
    if (atBottomRef.current) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [worktreePath, items, error, permission]);

  function send() {
    if (busy || !draft.trim()) return;
    atBottomRef.current = true;
    setChatDraft(worktreePath, '');
    void sendChatMessage(worktreePath, draft, agent.id);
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
                Chat with {agent.name}. It works in this worktree, and you can stop it at any time.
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
            onRespond={optionId => void respondToChatPermission(worktreePath, permission.requestId, optionId)}
          />
        )}
        <div className="shrink-0 rounded-xl border border-(--sg-input-border) bg-(--sg-input-bg) focus-within:border-(--sg-input-focus)">
          <textarea
            value={draft}
            onChange={e => setChatDraft(worktreePath, e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            aria-label="Message the agent"
            placeholder={busy ? 'Write your next message…' : 'Message the agent…'}
            className="block w-full resize-none border-none bg-transparent px-3.5 pt-2.5 pb-1 text-[13px] text-(--sg-text) outline-none"
            data-testid="input-chat-prompt"
          />
          <div className="flex items-center gap-2 pr-2 pb-2 pl-1.5">
            {(agents.length > 1 || agentName !== agent.name) && (
              <AgentPicker
                agents={agents}
                name={agentName}
                currentId={agentName === agent.name ? agent.id : null}
                disabled={busy}
                onPick={next => setChatAgent(worktreePath, next)}
              />
            )}
            {configOptions.length > 0
              ? <ChatSettings options={configOptions} onChange={(configId, value) => void setChatConfigOption(worktreePath, configId, value)} />
              : <div className="flex-1" />}
            {busy ? (
              <button
                type="button"
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-(--sg-danger) bg-transparent px-3 text-xs font-semibold text-(--sg-danger) hover:bg-(--sg-danger)/10 disabled:cursor-default disabled:opacity-60"
                onClick={() => void stopChatTurn(worktreePath)}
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
                onClick={send}
                disabled={!draft.trim()}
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

function AgentPicker({ agents, name, currentId, disabled, onPick }: {
  agents: ChatAgent[];
  name: string;
  currentId: string | null;
  disabled: boolean;
  onPick: (agent: ChatAgent) => void;
}) {
  const menu = useContextMenu();
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-label={`Agent: ${name}`}
      title={disabled ? 'Stop the agent to switch to another one' : 'Choose which agent to chat with'}
      disabled={disabled}
      onClick={e => menu.open(e, agents.map(agent => ({
        label: agent.name,
        icon: agent.id === currentId ? <Check size={14} /> : <Bot size={14} />,
        onClick: () => { if (agent.id !== currentId) onPick(agent); },
      })))}
      className="flex min-h-7 max-w-[40%] shrink-0 cursor-pointer items-center gap-1 rounded-md border-none bg-transparent px-2 text-xs text-(--sg-text-dim) hover:bg-(--sg-surface-raised) hover:text-(--sg-text) disabled:cursor-default disabled:opacity-60"
      data-testid="btn-chat-agent"
    >
      <Bot size={12} className="shrink-0" />
      <span className="truncate">{name}</span>
      <ChevronDown size={12} className="shrink-0" />
    </button>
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
