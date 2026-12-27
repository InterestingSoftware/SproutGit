/**
 * Types for the Integrated (structured chat) AI agent mode — the "Chat" tab.
 *
 * The main process talks to the configured agent over the Agent Client
 * Protocol (ACP, see https://agentclientprotocol.com) instead of a
 * vendor-specific stdout format. Whichever ACP-mode command is configured
 * (Claude, Gemini, Codex, ...), its `session/update` notifications and
 * `session/request_permission` requests are normalized into the
 * `ChatStreamEvent`s below for the renderer.
 */

/** Lines a file edit adds and removes. */
export type ChatToolDiff = {
  path: string;
  /** True when the edit creates the file. */
  created: boolean;
  added: number;
  removed: number;
  /** Changed lines only, each prefixed with `+` or `-`. */
  text: string;
};

/** `stopped` is only ever set by the renderer, for a tool cut short by the user. */
export type ChatToolStatus = 'running' | 'completed' | 'failed' | 'stopped';

/** A single tool invocation surfaced mid-stream. */
export type ChatToolUse = {
  id: string;
  title: string;
  status: ChatToolStatus;
  /** The shell command, when the tool runs one. */
  command?: string;
  /** File changes, when the tool edits files. */
  diffs?: ChatToolDiff[];
  /** Raw tool input, shown when there is no command or diff to show instead. */
  input?: unknown;
  output?: string;
};

/** Hint about the nature of a permission option (ACP `PermissionOptionKind`). */
export type ChatPermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

/** One choice offered to the user for a pending tool-call permission request. */
export type ChatPermissionOption = {
  id: string;
  name: string;
  kind: ChatPermissionOptionKind;
};

/** A tool call awaiting user authorization before the agent will execute it. */
export type ChatPermissionRequest = {
  requestId: string;
  toolUse: ChatToolUse;
  options: ChatPermissionOption[];
};

/** One selectable value of a `select`-kind session config option (ACP `SessionConfigSelectOption`). */
export type ChatConfigOptionValue = {
  id: string;
  name: string;
  description?: string;
  /** Group label, if the agent grouped its options (ACP `SessionConfigSelectGroup`) — flattened here for simplicity. */
  group?: string;
};

/**
 * A session-scoped setting the agent exposes generically via ACP's
 * `session/set_config_option` mechanism — model choice is the main example
 * (category `"model"`), but agents can expose others (e.g. reasoning effort).
 */
export type ChatConfigOption =
  | { id: string; name: string; description?: string; category?: string; kind: 'select'; currentValue: string; values: ChatConfigOptionValue[] }
  | { id: string; name: string; description?: string; category?: string; kind: 'boolean'; currentValue: boolean };

/** Normalized event emitted by the main process as it translates the agent's ACP session updates. */
export type ChatStreamEvent =
  | { type: 'assistant_text_delta'; messageId: string; text: string }
  | { type: 'assistant_message_start'; messageId: string }
  | { type: 'assistant_message_end'; messageId: string }
  | { type: 'tool_use'; messageId: string; toolUse: ChatToolUse }
  /** Agents often announce a tool first and fill in its command, title or output later. */
  | { type: 'tool_update'; messageId: string; toolUseId: string; changes: Partial<Omit<ChatToolUse, 'id'>> }
  | { type: 'permission_request'; requestId: string; toolUse: ChatToolUse; options: ChatPermissionOption[] }
  | { type: 'config_options'; options: ChatConfigOption[] }
  | { type: 'result'; success: boolean; summary: string; cancelled?: boolean }
  | { type: 'error'; message: string };

/** Pushed to the renderer as the Chat session's stream is parsed. */
export type ChatSessionEvent = {
  sessionId: string;
  event: ChatStreamEvent;
};

/** Pushed once the underlying process exits. */
export type ChatSessionExitEvent = {
  sessionId: string;
  exitCode: number;
};
