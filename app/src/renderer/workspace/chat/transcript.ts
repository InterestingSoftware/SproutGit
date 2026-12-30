/** Chat transcript state: how the agent's stream events build up the messages shown in the Chat tab. */
import type { ChatStreamEvent, ChatToolUse } from '@sproutgit/types';

/** A tool call plus the times it was seen starting and ending, for its duration. */
export type ToolStep = ChatToolUse & { startedAt: number; endedAt?: number };

/** Text and tool calls in the order the agent produced them; consecutive tool calls share one part. */
export type AssistantPart = { type: 'text'; text: string } | { type: 'tools'; steps: ToolStep[] };

export type TranscriptItem =
  | { type: 'user'; id: string; text: string }
  | { type: 'assistant'; id: string; parts: AssistantPart[]; streaming: boolean }
  /** `agentSwitch` marks where another agent took over the chat. */
  | { type: 'note'; id: string; text: string; agentSwitch?: true };

function appendText(parts: AssistantPart[], text: string): AssistantPart[] {
  const last = parts.at(-1);
  if (last?.type === 'text') return [...parts.slice(0, -1), { type: 'text', text: last.text + text }];
  return [...parts, { type: 'text', text }];
}

function appendStep(parts: AssistantPart[], step: ToolStep): AssistantPart[] {
  const last = parts.at(-1);
  if (last?.type === 'tools') return [...parts.slice(0, -1), { type: 'tools', steps: [...last.steps, step] }];
  return [...parts, { type: 'tools', steps: [step] }];
}

function mapSteps(parts: AssistantPart[], fn: (step: ToolStep) => ToolStep): AssistantPart[] {
  return parts.map(part => (part.type === 'tools' ? { ...part, steps: part.steps.map(fn) } : part));
}

function mapAssistant(
  items: TranscriptItem[],
  id: string,
  fn: (parts: AssistantPart[]) => AssistantPart[],
): TranscriptItem[] {
  return items.map(item => (item.type === 'assistant' && item.id === id ? { ...item, parts: fn(item.parts) } : item));
}

/** Applies the events that change the transcript; any other event returns `items` unchanged. */
export function applyTranscriptEvent(items: TranscriptItem[], event: ChatStreamEvent, now: number): TranscriptItem[] {
  switch (event.type) {
    case 'assistant_message_start':
      // Message ids restart with each agent process, so an earlier conversation can hold the same one.
      return [
        ...items.map((item, i) => (item.id === event.messageId ? { ...item, id: `${item.id}@${i}` } : item)),
        { type: 'assistant', id: event.messageId, parts: [], streaming: true },
      ];
    case 'assistant_text_delta':
      return mapAssistant(items, event.messageId, parts => appendText(parts, event.text));
    case 'tool_use': {
      const done = event.toolUse.status !== 'running';
      return mapAssistant(items, event.messageId, parts =>
        appendStep(parts, { ...event.toolUse, startedAt: now, ...(done ? { endedAt: now } : {}) }));
    }
    case 'tool_update': {
      const { status } = event.changes;
      const ended = status !== undefined && status !== 'running';
      return mapAssistant(items, event.messageId, parts => mapSteps(parts, step =>
        step.id === event.toolUseId ? { ...step, ...event.changes, ...(ended ? { endedAt: step.endedAt ?? now } : {}) } : step));
    }
    case 'assistant_message_end':
      return items.map(item => (item.type === 'assistant' && item.id === event.messageId ? { ...item, streaming: false } : item));
    default:
      return items;
  }
}

/**
 * Closes off the current turn. Tools still running can't finish any more;
 * after a stop, ones that failed from `stoppedAt` on were cut short rather
 * than broken.
 */
export function endTurn(items: TranscriptItem[], now: number, stoppedAt?: number): TranscriptItem[] {
  return items.map(item => {
    if (item.type !== 'assistant') return item;
    return {
      ...item,
      streaming: false,
      parts: mapSteps(item.parts, step => {
        const cutShort = step.status === 'running'
          || (stoppedAt !== undefined && step.status === 'failed' && (step.endedAt ?? 0) >= stoppedAt);
        return cutShort ? { ...step, status: 'stopped', endedAt: step.endedAt ?? now } : step;
      }),
    };
  });
}

/** Fills in what a permission request leaves out (some agents send only the tool's id) from the tool call it's about. */
export function withKnownDetails(toolUse: ChatToolUse, items: TranscriptItem[]): ChatToolUse {
  for (const item of [...items].reverse()) {
    if (item.type !== 'assistant') continue;
    for (const part of item.parts) {
      const step = part.type === 'tools' ? part.steps.find(s => s.id === toolUse.id) : undefined;
      if (step) return { ...step, ...toolUse, title: toolUse.title === toolUse.id ? step.title : toolUse.title };
    }
  }
  return toolUse;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Created 3 files, ran 1 command" */
export function summarizeSteps(steps: ToolStep[]): string {
  let commands = 0;
  let other = 0;
  const created = new Set<string>();
  const edited = new Set<string>();
  for (const step of steps) {
    if (step.command !== undefined) commands++;
    else if (step.diffs) for (const diff of step.diffs) (diff.created ? created : edited).add(diff.path);
    else other++;
  }
  for (const path of created) edited.delete(path);
  const text = [
    created.size && `created ${count(created.size, 'file', 'files')}`,
    edited.size && `edited ${count(edited.size, 'file', 'files')}`,
    commands && `ran ${count(commands, 'command', 'commands')}`,
    other && `used ${count(other, 'other tool', 'other tools')}`,
  ].filter(Boolean).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "0.4s", "38s", "1m 12s" */
export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  return formatElapsed(ms);
}

/** Whole seconds, for a counter that ticks: "4s", "1m 12s". */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
