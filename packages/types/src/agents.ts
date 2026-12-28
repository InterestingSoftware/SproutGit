/**
 * The invocation mode for the configured AI agent.
 * - `terminal`: spawned as a raw PTY session in a Terminal tab (works for any CLI).
 * - `integrated`: spawned in Agent Client Protocol (ACP) mode and rendered as
 *   a chat UI in the Chat tab. Only offered when the configured command is
 *   recognized as supporting ACP mode — see `commandSupportsIntegratedMode`.
 */
export type AgentInvocationMode = 'integrated' | 'terminal';

/**
 * Legacy shape of the (pre-roster) single configured AI agent — command +
 * args, same shape as the editor/diff-tool/merge-tool settings rows. Kept
 * only so the database layer can recognize and migrate a value stored under
 * this shape into the roster on first read after upgrading; nothing new
 * should be written in this shape.
 */
export type AgentConfig = {
  command: string;
  args: string[];
  mode: AgentInvocationMode;
};

/**
 * One named agent in the user's roster — command + args + per-agent
 * environment variables (API keys, base URLs, etc. without polluting the
 * global environment), plus an explicit `acp` flag: the user's own assertion
 * that this command speaks Agent Client Protocol, rather than the command
 * having to match the hardcoded `ACP_PRESET_TOKENS` allowlist. Recognized
 * presets still default `acp` to `true` when added via a quick-add button
 * (see `commandSupportsIntegratedMode`), but any command can be flagged this
 * way — obscure or internal ACP-speaking CLIs included.
 */
export type AgentRosterEntry = {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  mode: AgentInvocationMode;
  /** User-asserted: does this command speak Agent Client Protocol? Gates Integrated mode alongside `commandSupportsIntegratedMode`. */
  acp: boolean;
};

/** The user's full set of configured coding agents, plus which one is used by default (agent:launch / chat:start when no agentId is specified). */
export type AgentRoster = {
  agents: AgentRosterEntry[];
  defaultAgentId: string;
};

/** Minimal fields needed to run agent:test against unsaved edits in the Settings UI, before the entry is saved to the roster. */
export type AgentTestInput = {
  name?: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  acp: boolean;
};

/** Agent name/version/capabilities reported back by a real ACP `initialize` handshake (agent:test, for acp-flagged agents). */
export type AcpHandshakeInfo = {
  name: string;
  version?: string;
  capabilities: string[];
};

/** Pushed to the renderer when an agent-launched PTY session is spawned, so it can be added as a terminal tab. */
export type AgentTerminalLaunchEvent = {
  terminalId: string;
  cwd: string;
  agentId: string;
  agentName: string;
};

/** A recognized agent CLI preset shown as a quick-pick button in Settings. */
export type AgentPreset = {
  id: string;
  name: string;
  command: string;
  args: string[];
  /** Whether this preset's command is recognized as supporting Integrated (structured streaming) mode. */
  supportsIntegrated: boolean;
};

/**
 * Whether the configured agent's ACP mode needs a separate adapter package
 * installed (e.g. Claude Code, Codex CLI) and, if so, whether it's already
 * resolvable (on PATH or previously installed by SproutGit itself).
 * `null` when the configured command doesn't use a separate adapter at all
 * (native ACP support via a flag/subcommand, e.g. Gemini/Kiro/Cursor).
 */
export type AcpAdapterStatus = {
  npmPackage: string;
  label: string;
  bin: string;
  installed: boolean;
  /** Version of the copy SproutGit runs, or `null` if it isn't installed or its version can't be read. */
  installedVersion: string | null;
  /** Rough download size, for the install button's confirmation copy. */
  approxSizeMb: number;
  /** Whether `npm` is resolvable on PATH — SproutGit's on-demand install shells out to it. */
  npmAvailable: boolean;
};

/** How an installed ACP adapter compares with the newest version on npm. */
export type AcpAdapterUpdateCheck = {
  npmPackage: string;
  label: string;
  installedVersion: string | null;
  /** `null` if npm couldn't be reached. */
  latestVersion: string | null;
  updateAvailable: boolean;
};

/** Pushed to the renderer while an ACP adapter install is in progress. */
export type AcpAdapterInstallEvent = {
  npmPackage: string;
  status: 'progress' | 'done' | 'error';
  message: string;
};

/**
 * The recognized command-basename tokens for each ACP-capable preset — the
 * single source of truth for "is this command ACP-capable". The main
 * process's per-preset invocation table (app/src/main/ipc/agents.ts) and the
 * renderer's Settings UI (which can't import main-process code across the
 * IPC boundary) both derive their token matching from this list, so they
 * can't drift out of sync with each other.
 */
export const ACP_PRESET_TOKENS = {
  claudeCode: ['claude', 'claude-code'],
  gemini: ['gemini'],
  codex: ['codex'],
  kiro: ['kiro', 'kiro-cli'],
  cursor: ['cursor-agent'],
} satisfies Record<string, readonly string[]>;

/** Flattened set of every token recognized by any ACP preset above. */
export const ACP_CAPABLE_TOKENS: readonly string[] = Object.values(ACP_PRESET_TOKENS).flat();

/**
 * Whether `command` is one of the recognized ACP-capable CLIs. `command` is
 * always just the binary (args live separately), so this takes the path's
 * basename directly — splitting on whitespace first would break an absolute
 * path containing spaces (common on Windows).
 */
export function isAcpCapableCommand(command: string): boolean {
  return ACP_CAPABLE_TOKENS.includes(commandBasename(command));
}

/** The lowercased basename of a command, without wrapping quotes or a Windows executable extension. */
export function commandBasename(command: string): string {
  const trimmed = command.trim().replace(/^["']|["']$/g, '');
  return trimmed.split(/[\\/]/).pop()?.toLowerCase().replace(/\.(exe|cmd|bat)$/, '') ?? '';
}

/** Whether a roster agent can be used by features that talk to agents over ACP. */
export function agentSupportsAcp(agent: Pick<AgentRosterEntry, 'command' | 'acp'>): boolean {
  return isAcpCapableCommand(agent.command) || (agent.acp && agent.command.trim() !== '');
}

/** Whether an agent can be picked in the Chat tab. */
export function agentSupportsChat(agent: Pick<AgentRosterEntry, 'command' | 'acp' | 'mode'>): boolean {
  return agent.mode === 'integrated' && agentSupportsAcp(agent);
}

/**
 * Numbers agents that share a name ("Claude Code", "Claude Code 2"), so they
 * can be told apart in menus. The first keeps its name, and a number that
 * another agent already uses is skipped.
 */
export function withUniqueAgentNames(roster: AgentRoster): AgentRoster {
  const key = (name: string) => name.trim().toLowerCase();
  const taken = new Set(roster.agents.map(a => key(a.name)));
  const seen = new Set<string>();
  const agents = roster.agents.map(agent => {
    if (!seen.has(key(agent.name))) {
      seen.add(key(agent.name));
      return agent;
    }
    const base = agent.name.trim() || 'Agent';
    let n = 2;
    while (taken.has(key(`${base} ${n}`))) n++;
    const name = `${base} ${n}`;
    taken.add(key(name));
    seen.add(key(name));
    return { ...agent, name };
  });
  return { ...roster, agents };
}
