import { describe, expect, it } from 'vitest';
import { argsIgnoredByChat, readClaudeChatArgs, readCodexChatArgs } from '../agent-chat-args.js';
import { commandBasename, withUniqueAgentNames, type AgentRosterEntry } from '../agents.js';

function names(...input: string[]): string[] {
  const agents = input.map((name, i): AgentRosterEntry => ({ id: String(i), name, command: 'x', args: [], env: {}, mode: 'terminal', acp: false }));
  return withUniqueAgentNames({ agents, defaultAgentId: '0' }).agents.map(a => a.name);
}

describe('withUniqueAgentNames', () => {
  it('numbers agents that share a name, keeping the first', () => {
    expect(names('Claude Code', 'Kiro', 'Claude Code', 'claude code ')).toEqual(['Claude Code', 'Kiro', 'Claude Code 2', 'claude code 3']);
  });

  it('skips numbers already in use, and leaves its own result alone', () => {
    const once = names('Claude', 'Claude', 'Claude 2');
    expect(once).toEqual(['Claude', 'Claude 3', 'Claude 2']);
    expect(names(...once)).toEqual(once);
  });
});

describe('commandBasename', () => {
  it('ignores the folder, quotes, case and a Windows extension', () => {
    expect(commandBasename('"C:\\Program Files\\Claude\\Claude.EXE"')).toBe('claude');
    expect(commandBasename('/opt/bin/codex')).toBe('codex');
  });
});

describe('readClaudeChatArgs', () => {
  it('translates the arguments the adapter has options for', () => {
    expect(readClaudeChatArgs([
      '--model', 'opus', '--effort=high', '--add-dir', '../a', '../b', '--add-dir', '../c', '--allowedTools', 'Bash(git log:*)', 'Edit',
    ])).toEqual({
      options: { model: 'opus', effort: 'high', additionalDirectories: ['../a', '../b', '../c'], allowedTools: ['Bash(git log:*)', 'Edit'] },
      startMode: null,
      ignored: [],
    });
  });

  it('reads the permission mode from either flag', () => {
    expect(readClaudeChatArgs(['--permission-mode', 'plan']).startMode).toBe('plan');
    expect(readClaudeChatArgs(['--permission-mode=manual']).startMode).toBe('default');
    expect(readClaudeChatArgs(['--dangerously-skip-permissions']).startMode).toBe('bypassPermissions');
  });

  it('passes other flags on, one value each', () => {
    expect(readClaudeChatArgs(['--verbose', '--mcp-config', 'a.json', '--mcp-config', 'b.json'])).toEqual({
      options: { extraArgs: { verbose: null, 'mcp-config': 'a.json' } },
      startMode: null,
      ignored: ['--mcp-config b.json'],
    });
  });

  it('reports what only works in a terminal', () => {
    expect(readClaudeChatArgs(['fix it', '-c', '--resume', 'abc', '--output-format=json'])).toEqual({
      options: {},
      startMode: null,
      ignored: ['fix it', '-c', '--resume abc', '--output-format=json'],
    });
  });
});

describe('readCodexChatArgs', () => {
  it('turns the model and -c overrides into config', () => {
    expect(readCodexChatArgs(['-m', 'gpt-6', '-c', 'model_reasoning_effort="high"', '--config=tools.web_search=true', '-c', 'model_provider=work'])).toEqual({
      config: { model: 'gpt-6', model_reasoning_effort: 'high', 'tools.web_search': true, model_provider: 'work' },
      startMode: null,
      ignored: [],
    });
  });

  it('maps sandboxes the adapter has a mode for, and reports the rest', () => {
    expect(readCodexChatArgs(['--sandbox', 'read-only']).startMode).toBe('read-only');
    expect(readCodexChatArgs(['--yolo']).startMode).toBe('agent-full-access');
    expect(readCodexChatArgs(['--sandbox', 'danger-full-access', '--search', '-c', 'a={ b = 1 }']))
      .toEqual({ config: {}, startMode: null, ignored: ['--sandbox danger-full-access', '--search', '-c a={ b = 1 }'] });
  });
});

describe('argsIgnoredByChat', () => {
  it('only concerns agents that chat through an adapter', () => {
    expect(argsIgnoredByChat('claude', ['-c'])).toEqual(['-c']);
    expect(argsIgnoredByChat('codex', ['--search'])).toEqual(['--search']);
    expect(argsIgnoredByChat('gemini', ['-c'])).toEqual([]);
  });
});
