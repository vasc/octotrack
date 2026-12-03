import { contracts } from "@octotrack/core/contracts";
import { useMemo } from "react";
import { useOpQuery } from "./useOp.ts";

/**
 * Every repo here, to pick from or to name: their keys, each one's name ("Meals", which a chip leads with, its key
 * small after it), each one's GitHub name where one is set, and whether they are still loading or could not load.
 * Asked for only while something needs them, when `enabled` says so.
 */
export function useRepos({ enabled = true }: { enabled?: boolean } = {}) {
  const projects = useOpQuery(contracts.projectList, {}, { enabled });
  const cards = projects.data;
  const repos = useMemo(() => (cards ?? []).map((card) => card.project.ref), [cards]);
  const repoNames = useMemo(
    () => Object.fromEntries((cards ?? []).map((card) => [card.project.ref, card.project.name])),
    [cards],
  );
  const githubNames = useMemo(
    () => new Map((cards ?? []).map((card) => [card.project.ref, card.project.repo ?? card.project.ref])),
    [cards],
  );
  return {
    repos,
    repoNames,
    /** A repo by its GitHub name where one is set, else its key, as the boards show it. */
    githubNames,
    loading: projects.isPending,
    error: projects.error,
    retry: () => void projects.refetch(),
  };
}
