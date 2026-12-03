import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { syncGithub } from "../api/client.ts";

/** Coming back twice within this is one return: GitHub is not asked again. */
const SYNC_GAP_MS = 5_000;

/**
 * Syncs these GitHub repos when the developer comes back to the dashboard, as they do after merging in GitHub, so the
 * merge shows at once rather than at the next sync (D20). The window regaining focus is an event from outside React,
 * which is what an effect is for; the time of the last sync is kept in a ref, since it never changes what is drawn.
 */
export function useSyncOnFocus(repos: readonly string[]): void {
  const client = useQueryClient();
  const last = useRef(0);
  const key = repos.join(" ");
  useEffect(() => {
    const named = key === "" ? [] : key.split(" ");
    if (named.length === 0) return;
    const sync = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - last.current < SYNC_GAP_MS) return;
      last.current = now;
      // A sync that fails changes nothing on screen: its failure is recorded with the repo and shown as stale.
      void syncGithub(named)
        .then(() => client.invalidateQueries())
        .catch(() => {});
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [key, client]);
}
