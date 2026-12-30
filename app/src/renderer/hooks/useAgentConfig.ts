import { useEffect, useMemo, useState } from "react";
import { agentSupportsChat } from "@sproutgit/types";
import { api } from "../api.js";
import { reportError } from "../error-reporting.js";
import type { AgentRoster, AgentRosterEntry } from "@sproutgit/types";

/** Loads the agent roster (Settings → AI) once on mount and works out which agents can be launched and chatted with. */
export function useAgentConfig() {
  const [agentRoster, setAgentRoster] = useState<AgentRoster | null>(null);

  useEffect(() => {
    // A failure here leaves the Chat tab looking unconfigured with no
    // indication why — surface it instead.
    void api
      .getAgentRoster()
      .then(setAgentRoster)
      .catch((err: unknown) =>
        reportError("Failed to load agent configuration", err),
      );
  }, []);

  const agentConfig: AgentRosterEntry | null = agentRoster
    ? (agentRoster.agents.find((a) => a.id === agentRoster.defaultAgentId) ??
      agentRoster.agents[0] ??
      null)
    : null;

  /** Agents with a command set, the default one first. */
  const agents = useMemo(() => {
    const defaultId = agentRoster?.defaultAgentId;
    return (agentRoster?.agents ?? [])
      .filter((a) => a.command.trim())
      .sort((a, b) => Number(b.id === defaultId) - Number(a.id === defaultId));
  }, [agentRoster]);

  /** Agents the Chat tab offers. A chat starts with the first one unless the user picks another. */
  const chatAgents = useMemo(() => agents.filter(agentSupportsChat), [agents]);

  return { agentRoster, agentConfig, agents, chatAgents };
}
