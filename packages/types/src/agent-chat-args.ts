/**
 * Claude Code and Codex CLI chat through a separate adapter that never sees
 * the CLI's own arguments. This translates the ones a user configured into
 * what each adapter accepts instead, and reports the rest, so Settings can say
 * which arguments only apply in a terminal.
 */
import { ACP_PRESET_TOKENS, commandBasename } from './agents.js';

/** The Claude Agent SDK options the arguments translate to (a subset of its `Options`). */
export type ClaudeChatOptions = {
  model?: string;
  effort?: string;
  settings?: string;
  additionalDirectories?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Any other flag, passed to Claude Code as written. `null` for a flag without a value. */
  extraArgs?: Record<string, string | null>;
};

export type ClaudeChatArgs = {
  options: ClaudeChatOptions;
  /** Permission mode to start in. The adapter sets its own, so this has to be applied after the session starts. */
  startMode: string | null;
  /** Arguments that have no effect in Chat, as written. */
  ignored: string[];
};

export type CodexChatArgs = {
  /** Codex config overrides, for the adapter's CODEX_CONFIG. */
  config: Record<string, unknown>;
  /** Access mode to start in, by the adapter's id. */
  startMode: string | null;
  ignored: string[];
};

type Flag = { name: string; values: string[]; raw: string };

/** Splits arguments into flags with their values. A value before any flag is a flag with an empty name. */
function readFlags(args: string[]): Flag[] {
  const flags: Flag[] = [];
  for (const arg of args) {
    const current = flags.at(-1);
    if (!arg.startsWith('-')) {
      if (current?.name) {
        current.values.push(arg);
        current.raw += ` ${arg}`;
      } else {
        flags.push({ name: '', values: [arg], raw: arg });
      }
      continue;
    }
    const eq = arg.indexOf('=');
    flags.push(eq === -1
      ? { name: arg, values: [], raw: arg }
      : { name: arg.slice(0, eq), values: [arg.slice(eq + 1)], raw: arg });
  }
  return flags;
}

/** Flags that pick a conversation, an output format or a way to run, which Chat decides for itself. */
const CLAUDE_TERMINAL_ONLY = new Set([
  '--print', '--output-format', '--input-format', '--include-partial-messages', '--replay-user-messages',
  '--resume', '--continue', '--session-id', '--fork-session', '--from-pr', '--no-session-persistence',
  '--permission-prompt-tool', '--sdk-url', '--worktree', '--tmux', '--bg', '--background', '--ide', '--version', '--help',
]);

export function readClaudeChatArgs(args: string[]): ClaudeChatArgs {
  const options: ClaudeChatOptions = {};
  const extraArgs: Record<string, string | null> = {};
  const ignored: string[] = [];
  let startMode: string | null = null;

  for (const { name, values, raw } of readFlags(args)) {
    const value = values[0];
    const single = values.length === 1 && value !== undefined;
    if (name === '--model' && single) options.model = value;
    else if (name === '--effort' && single) options.effort = value;
    else if (name === '--settings' && single) options.settings = value;
    else if (name === '--permission-mode' && single) startMode = value === 'manual' ? 'default' : value;
    else if (name === '--dangerously-skip-permissions' && values.length === 0) startMode = 'bypassPermissions';
    // Chat always offers that mode, so there is nothing to pass on.
    else if (name === '--allow-dangerously-skip-permissions' && values.length === 0) continue;
    else if (name === '--add-dir' && values.length > 0) (options.additionalDirectories ??= []).push(...values);
    else if ((name === '--allowedTools' || name === '--allowed-tools') && values.length > 0) (options.allowedTools ??= []).push(...values);
    else if ((name === '--disallowedTools' || name === '--disallowed-tools') && values.length > 0) (options.disallowedTools ??= []).push(...values);
    else if (!name.startsWith('--') || name === '--' || CLAUDE_TERMINAL_ONLY.has(name)) ignored.push(raw);
    // The adapter takes one value for each flag.
    else if (values.length > 1 || name.slice(2) in extraArgs) ignored.push(raw);
    else extraArgs[name.slice(2)] = value ?? null;
  }
  if (Object.keys(extraArgs).length > 0) options.extraArgs = extraArgs;
  return { options, startMode, ignored };
}

/** Reads the value of `-c key=value`: JSON covers TOML's strings, numbers, booleans and lists, and Codex takes anything else as text. */
function readCodexConfigValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Codex sandboxes that the adapter has an access mode for. */
const CODEX_SANDBOX_MODES = ['read-only', 'workspace-write'];

export function readCodexChatArgs(args: string[]): CodexChatArgs {
  const config: Record<string, unknown> = {};
  const ignored: string[] = [];
  let startMode: string | null = null;

  for (const { name, values, raw } of readFlags(args)) {
    // `--config=key=value` is split at its first "=", like any other flag.
    const value = values[0];
    const single = values.length === 1 && value !== undefined;
    if ((name === '--model' || name === '-m') && single) config['model'] = value;
    else if ((name === '--sandbox' || name === '-s') && single && CODEX_SANDBOX_MODES.includes(value)) startMode = value;
    else if ((name === '--dangerously-bypass-approvals-and-sandbox' || name === '--yolo') && values.length === 0) startMode = 'agent-full-access';
    else if ((name === '--config' || name === '-c') && single && /^[^=]+=(?!\s*\{)/.test(value)) {
      const eq = value.indexOf('=');
      config[value.slice(0, eq).trim()] = readCodexConfigValue(value.slice(eq + 1).trim());
    } else ignored.push(raw);
  }
  return { config, startMode, ignored };
}

/** The configured arguments that have no effect in Chat. Always empty for agents that speak ACP themselves, which get their arguments as they are. */
export function argsIgnoredByChat(command: string, args: string[]): string[] {
  const token = commandBasename(command);
  if ((ACP_PRESET_TOKENS.claudeCode as readonly string[]).includes(token)) return readClaudeChatArgs(args).ignored;
  if ((ACP_PRESET_TOKENS.codex as readonly string[]).includes(token)) return readCodexChatArgs(args).ignored;
  return [];
}
