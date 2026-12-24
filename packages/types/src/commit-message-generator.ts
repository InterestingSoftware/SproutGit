import { agentSupportsAcp, commandBasename, type AgentRoster } from './agents.js';

/**
 * What drafts commit messages, persisted under the `commitMessageGenerator`
 * settings key (JSON-encoded) in the config DB `settings` k/v table.
 *
 * - `agent`: one of the agents in the roster, over ACP. `agentId: null`
 *   follows whichever agent is the default.
 * - `command`: the user's own command. The staged diff is written to its stdin
 *   and it prints the message.
 */
export type CommitMessageGeneratorSettings =
  | { kind: 'agent'; agentId: string | null }
  | { kind: 'command'; command: string; args: string[] };

export const DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS: CommitMessageGeneratorSettings = { kind: 'agent', agentId: null };

/** Result of a COMMITMSG_GENERATE call — exactly one of the two fields is set. */
export type CommitMessageGenerateResult =
  | { message: string; error?: undefined }
  | { message?: undefined; error: string };

const LEGACY_PROMPT =
  'Write a commit message for this staged diff. Match the style of the recent commit subjects in $SPROUTGIT_RECENT_COMMITS. Output ONLY the commit message, no preamble.';

/**
 * The presets offered before commit messages ran over ACP, when every setting
 * was stored as `{ presetId, command, args }`. Only used to tell an untouched
 * preset from a command the user edited — see parseCommitMessageGeneratorSettings().
 */
const LEGACY_PRESETS: Record<string, { command: string; args: string[] }> = {
  'claude-code': { command: 'claude', args: ['-p', LEGACY_PROMPT] },
  kiro: { command: 'kiro', args: ['chat', '--no-interactive', LEGACY_PROMPT] },
  codex: { command: 'codex', args: ['exec', LEGACY_PROMPT] },
  gemini: { command: 'gemini', args: ['-p', LEGACY_PROMPT] },
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === 'string');
}

/** The roster agent that runs the same CLI as `command`, preferring the default agent. */
function matchingAgent(roster: AgentRoster, command: string): CommitMessageGeneratorSettings | null {
  const matches = roster.agents.filter(a => agentSupportsAcp(a) && commandBasename(a.command) === commandBasename(command));
  const first = matches[0];
  if (!first) return null;
  return { kind: 'agent', agentId: matches.some(a => a.id === roster.defaultAgentId) ? null : first.id };
}

/**
 * Reads the stored setting, falling back to the default agent if it is missing
 * or malformed.
 *
 * Settings saved in the old preset shape are converted on every read: an
 * untouched preset becomes the roster agent for the same CLI, and anything
 * else — a custom command, an edited preset, or a preset for a CLI that isn't
 * in the roster — keeps running exactly the command it ran before.
 */
export function parseCommitMessageGeneratorSettings(raw: string | null, roster: AgentRoster): CommitMessageGeneratorSettings {
  if (!raw) return DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS;
  let value: Record<string, unknown> | null;
  try {
    value = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    return DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS;
  }
  if (!value || typeof value !== 'object') return DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS;

  const { kind, agentId, presetId, command, args } = value;
  if (kind === 'agent') return { kind, agentId: typeof agentId === 'string' ? agentId : null };
  if (typeof command !== 'string' || !isStringArray(args)) return DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS;

  if (kind === undefined && typeof presetId === 'string') {
    const preset = LEGACY_PRESETS[presetId];
    const untouched = preset?.command === command && JSON.stringify(preset.args) === JSON.stringify(args);
    const agent = untouched ? matchingAgent(roster, command) : null;
    if (agent) return agent;
  }
  return { kind: 'command', command, args };
}
