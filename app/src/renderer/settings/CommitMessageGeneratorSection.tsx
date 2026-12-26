import { Sparkles } from "lucide-react";
import { api } from "../api.js";
import { useEffect, useState } from "react";
import {
  agentSupportsAcp,
  DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS,
  type AgentRoster,
  type CommitMessageGeneratorSettings,
} from "@sproutgit/types";
import { Spinner, type ToastData } from "@sproutgit/ui";
import {
  loadCommitMessageGeneratorSettings,
  saveCommitMessageGeneratorSettings,
} from "../commit-message-generator-settings.js";
import { SettingsToolRow, type ToolPreset } from "./SettingsToolRow.js";

interface Props {
  onToast: (msg: string, variant?: ToastData["variant"]) => void;
  /** The agents configured in the section above; null until loaded. */
  roster: AgentRoster | null;
}

const DEFAULT_AGENT_PRESET = "default-agent";
const CUSTOM_PRESET = "custom";

export function CommitMessageGeneratorSection({ onToast, roster }: Props) {
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<CommitMessageGeneratorSettings>(
    DEFAULT_COMMIT_MESSAGE_GENERATOR_SETTINGS,
  );
  // Kept apart from `settings` so a typed command survives trying out an agent.
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");

  useEffect(() => {
    void loadCommitMessageGeneratorSettings()
      .then((loaded) => {
        setSettings(loaded);
        if (loaded.kind === "command") {
          setCommand(loaded.command);
          setArgsText(loaded.args.join("\n"));
        }
      })
      .catch((err: unknown) =>
        onToast(
          `Failed to load commit message generator settings: ${String(err)}`,
          "error",
        ),
      )
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isCustom = settings.kind === "command";
  const defaultAgent = roster?.agents.find(
    (a) => a.id === roster.defaultAgentId,
  );
  // An agent deleted from the roster falls back to the default one, matching
  // resolveRosterAgent() in the main process.
  const chosenAgent =
    settings.kind === "agent"
      ? roster?.agents.find((a) => a.id === settings.agentId)
      : undefined;

  function currentSettings(): CommitMessageGeneratorSettings {
    if (!isCustom) return settings;
    return {
      kind: "command",
      command: command.trim(),
      args: argsText
        .split("\n")
        .map((a) => a.trim())
        .filter(Boolean),
    };
  }

  function currentLabel(): string {
    if (isCustom) return command.trim() || "(not set)";
    if (chosenAgent) return chosenAgent.name;
    return defaultAgent ? `Default agent (${defaultAgent.name})` : "Default agent";
  }

  function selectPreset(id: string) {
    if (id === CUSTOM_PRESET) {
      // Saved once there is a command to save.
      setSettings({ kind: "command", command, args: [] });
      return;
    }
    const next: CommitMessageGeneratorSettings = {
      kind: "agent",
      agentId: id === DEFAULT_AGENT_PRESET ? null : id,
    };
    setSettings(next);
    void save(next);
  }

  async function save(next: CommitMessageGeneratorSettings) {
    try {
      await saveCommitMessageGeneratorSettings(next);
      onToast("Commit message generator saved", "success");
    } catch (err) {
      onToast(String(err), "error");
    }
  }

  const presets: ToolPreset[] = [
    {
      id: DEFAULT_AGENT_PRESET,
      name: "Default agent",
      active: !isCustom && !chosenAgent,
    },
    ...(roster?.agents ?? []).filter(agentSupportsAcp).map((agent) => ({
      id: agent.id,
      name: agent.name,
      active: chosenAgent?.id === agent.id,
    })),
    { id: CUSTOM_PRESET, name: "Custom command", active: isCustom },
  ];

  if (loading) {
    return (
      <div
        className="px-5 py-5 text-xs text-(--sg-text-dim) flex items-center gap-2"
        data-testid="commitmsg-section"
      >
        <Spinner size="sm" /> Loading...
      </div>
    );
  }

  return (
    <div data-testid="commitmsg-section">
      <SettingsToolRow
        testId="commitmsg-row"
        icon={<Sparkles size={13} />}
        title="AI Commit Messages"
        currentValueLabel={currentLabel()}
        presets={presets}
        onSelectPreset={selectPreset}
        hideCustom={!isCustom}
        // Command only -- args (which can contain multi-word prompt text
        // with internal spaces) are edited exclusively via the one-per-line
        // textarea below. Joining command+args into one line and
        // re-splitting on whitespace would silently shred any arg
        // containing a space.
        customValue={command}
        onCustomValueChange={setCommand}
        customPlaceholder="e.g. my-commit-writer"
        onSaveCustom={() => save(currentSettings())}
        onTest={() => api.testCommitMessageGenerator(currentSettings())}
        onToast={onToast}
        editExtra={
          isCustom && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-(--sg-text-faint)">
                Arguments (one per line, for fine control)
              </label>
              <textarea
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                rows={4}
                className="w-full resize-none rounded border border-(--sg-input-border) bg-(--sg-input-bg) px-2.5 py-1.5 font-mono text-xs text-(--sg-text)"
                placeholder={"--style\n$SPROUTGIT_RECENT_COMMITS"}
              />
              <button
                type="button"
                className="rounded border border-(--sg-border) px-3 py-1.5 text-xs text-(--sg-text) cursor-pointer bg-transparent"
                onClick={() => void save(currentSettings())}
              >
                Save Arguments
              </button>
            </div>
          )
        }
      />

      <div className="border-t border-(--sg-border) px-5 py-3 text-[11px] text-(--sg-text-faint) space-y-1">
        <p className="font-semibold text-(--sg-text-dim)">How it runs</p>
        {isCustom ? (
          <>
            <p>
              The staged diff is written to the command&apos;s stdin. The
              command must print the commit message (subject + optional body) to
              stdout — a non-zero exit code or empty stdout is treated as a
              failure.
            </p>
            <p>
              Available env vars: <code>SPROUTGIT_WORKSPACE</code>,{" "}
              <code>SPROUTGIT_WORKSPACE_NAME</code>,{" "}
              <code>SPROUTGIT_ROOT_PATH</code>,{" "}
              <code>SPROUTGIT_WORKTREES_PATH</code>,{" "}
              <code>SPROUTGIT_WORKTREE</code>,{" "}
              <code>SPROUTGIT_WORKTREE_NAME</code>, <code>SPROUTGIT_OS</code>,
              and <code>SPROUTGIT_RECENT_COMMITS</code> (the last 10 commit
              subjects, newline-separated — useful as a style reference).
              Reference them in an argument as{" "}
              <code>$SPROUTGIT_RECENT_COMMITS</code>; SproutGit substitutes the
              value directly (no shell is involved).
            </p>
          </>
        ) : (
          <p>
            The agent gets your staged diff and last 10 commit subjects over the
            Agent Client Protocol (ACP), the same connection Chat uses, with its
            own sign-in.
          </p>
        )}
      </div>
    </div>
  );
}
