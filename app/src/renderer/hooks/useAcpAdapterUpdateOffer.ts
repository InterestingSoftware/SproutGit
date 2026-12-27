import { useEffect } from "react";
import { api } from "../api.js";
import type { ToastFn } from "../toast-context.js";

/** Adapters already offered since the app started, so switching workspaces doesn't repeat the toast. */
const offered = new Set<string>();

/**
 * Tells the user when npm has a newer version of an ACP adapter one of their
 * agents uses. New models arrive in adapter updates, and Settings is the only
 * other place that shows one.
 */
export function useAcpAdapterUpdateOffer(toast: ToastFn, openSettings: () => void): void {
  useEffect(() => {
    if (api.isE2E) return;

    async function check() {
      const { agents } = await api.getAgentRoster();
      const checks = await Promise.all(agents.map(agent => api.checkAcpAdapterUpdate(agent.id)));
      for (const update of checks) {
        if (!update?.updateAvailable || offered.has(update.npmPackage)) continue;
        offered.add(update.npmPackage);
        toast(
          `${update.label} adapter ${update.latestVersion} is available. You have ${update.installedVersion}.`,
          "info",
          { label: "Open Settings", onClick: openSettings },
        );
      }
    }
    // Settings reports a failed check; nobody asked for this one.
    void check().catch(() => undefined);
    // Once per visit to a workspace: neither callback changes what is checked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
