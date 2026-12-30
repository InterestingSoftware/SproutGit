---
title: Setting up a coding agent
description: Configure Claude Code, Kiro, Cursor, Codex CLI, Gemini CLI, or any custom CLI as your AI coding agent.
---

Set up one or more AI coding agents in **Settings → AI**. Each has its own
name, command, arguments, environment variables and mode, and you can launch
any of them into any worktree.

## Pick a preset

The buttons at the top add an agent for the CLIs SproutGit knows about:

| Preset | Command |
|---|---|
| Claude Code | `claude` |
| Kiro | `kiro` |
| Cursor | `cursor-agent` |
| Codex CLI | `codex` |
| Gemini CLI | `gemini` |

Clicking a preset adds the agent and saves immediately. Each of these
must already be installed and on your `PATH` — SproutGit spawns the command
directly, it doesn't install the CLI for you.

## Use several agents

Click a preset again for another copy, which is named "Claude Code 2" and so
on until you rename it. Then choose **Edit** to make it different, for example:

- A work and a personal account, with a different API key in each one's
  environment variables.
- A quick model and a more capable one, with `claude --model haiku` and
  `claude --model opus`.
- One agent in Chat and another in a terminal.

The star marks the default agent. It comes first in menus, and SproutGit uses
it for new projects and, unless you choose another, for commit messages.

## Custom command

Not using one of the above, or want to pass extra flags? Choose **Custom**, or
**Edit** on an agent, and type a command with any arguments — anything you'd type at a shell prompt to start the agent works,
e.g. `claude --model opus` or a wrapper script of your own. Whatever you
type is saved as the binary plus its argument list.

## Terminal vs. Integrated mode

Every configured agent can run in **Terminal** mode: it launches as a raw
PTY session in a Terminal tab, scoped to whichever worktree you launched it
from. This works for any CLI, since it's just running a command in a
terminal.

**Integrated** mode instead streams the agent's structured output into a
dedicated **Chat** tab. It's only available for commands SproutGit
recognizes as speaking the
[Agent Client Protocol](https://agentclientprotocol.com) (ACP) — currently
Claude Code, Gemini CLI, Codex CLI, Kiro, and Cursor. For any other
command, tick **Speaks ACP** first if you know that it does.

In the Chat tab, each command or file change the agent makes is one line; click
it for the full command, its output, or the diff. Once the agent moves on, a
run of them folds into a summary such as "Created 3 files, ran 1 command".
**Stop** ends the current reply and keeps the conversation, so you can send
another message and carry on. The two menus under the message box hold the
agent's own settings: model and speed in one, permission mode in the other.

With more than one agent in Integrated mode, the first menu under the message
box chooses which one to chat with. Switching partway through starts a new
conversation, and the new agent can't see the earlier messages.

The agent keeps working while you're on another tab or worktree. Its
conversation lasts until you remove the worktree or close the workspace.

Two of those CLIs speak ACP natively via a flag or subcommand
(`gemini --acp`, `kiro-cli acp`, `cursor-agent acp`) and need nothing extra.
Claude Code and Codex CLI need a small separate adapter package, since
neither has a built-in ACP mode:

- Claude Code → `@agentclientprotocol/claude-agent-acp` (~220MB — it bundles
  a full compiled Claude Code binary, not a thin wrapper)
- Codex CLI → `@agentclientprotocol/codex-acp` (~245MB, same story)

If an agent's adapter isn't installed, the Agent row
shows an **Install** button (uses `npm` on your `PATH`) or you can install
it yourself:

```sh
npm install -g @agentclientprotocol/claude-agent-acp
# or
npm install -g @agentclientprotocol/codex-acp
```

The adapter runs its own copy of Claude Code or Codex. To use yours instead,
enter its full path as the command, for example `/usr/local/bin/claude`. It has
to be recent enough for the adapter.

Chat uses your arguments too, such as `--model`, `--effort`,
`--permission-mode` and `--add-dir` for Claude Code, or `--model` and `-c` for
Codex. Some only make sense in a terminal, such as `--continue`, and the
agent's **Edit** panel lists the ones Chat leaves out. Commit messages and
**New from idea** use only the model and effort from Claude Code's arguments.

SproutGit checks npm for newer adapter versions. When there is one, it tells
you when you open a workspace, and the Agent row shows an **Update** button.
New models often need a newer adapter, so update if one is missing from the
model list, then start a new chat. If you also have a global install,
SproutGit uses whichever version is newer and leaves the global one alone.

If the adapter isn't installed, saving still works — SproutGit just falls
back to Terminal mode for that agent until the adapter shows up.

## Testing your configuration

Use the **Test** action next to the Agent row to confirm SproutGit can
actually resolve and run your configured command before relying on it.

## Launching the agent

From an open workspace, launch an agent into any worktree with the robot button
on its row, its context menu, or the command palette. If you have several, the
button asks which one. The terminal tab is named after the agent. A live-session badge marks
worktrees with an agent currently running, so it's obvious at a glance
which ones are active.

## Generating commit messages

The "magic" button next to the commit message field sends your staged diff
and recent commit subjects to an agent, which drafts the message. By default
that's your default agent. To use another one, open **Settings → AI → AI
Commit Messages**.

The agent runs over ACP, like the Chat tab, whichever mode it's set to. So it
has to be one that speaks ACP, and Claude Code and Codex CLI need the adapter
described above. **New from idea** on the home screen works the same way.

Prefer your own tool? Choose **Custom command**: SproutGit writes the staged
diff to its stdin and uses what it prints as the message.
