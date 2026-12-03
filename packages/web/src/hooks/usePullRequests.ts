import { contracts } from "@octotrack/core/contracts";
import type { EntityDetail, QueueEntry } from "@octotrack/core/schemas";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { mergePr } from "../api/client.ts";
import { useOpQuery } from "./useOp.ts";

/**
 * Every repo's merge queue, and the Merge button (D20): which pull request it is merging, and why a merge did not
 * happen, by pull request, until it is pressed again.
 */
export function usePullRequests() {
  const queues = useOpQuery(contracts.queueShow, {});
  const client = useQueryClient();
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const merge = useMutation({
    mutationFn: mergePr,
    onMutate: (ref) => setFailures(({ [ref]: _cleared, ...rest }) => rest),
    onSuccess: (result, ref) => {
      if (!result.merged) setFailures((all) => ({ ...all, [ref]: result.message }));
    },
    onError: (error, ref) => setFailures((all) => ({ ...all, [ref]: error.message })),
    onSettled: () => client.invalidateQueries(),
  });
  return {
    queues,
    merging: merge.isPending ? (merge.variables ?? null) : null,
    failures,
    merge: (ref: string) => merge.mutate(ref),
  };
}

/** What the bar counts on Pull requests: entries marked ready that GitHub will merge, or null while it loads. */
export function useMergeCount(): number | null {
  const queues = useOpQuery(contracts.queueShow, {});
  return queues.data === undefined ? null : queues.data.reduce((sum, queue) => sum + queue.willMerge, 0);
}

/**
 * A pull request's entry in its repo's queue, and that queue's repo and length, for its panel; nothing while it loads,
 * for anything that is not a pull request, and for one not queued.
 */
export function useQueueEntry(entity: EntityDetail["entity"] | undefined): {
  entry?: QueueEntry;
  queue?: { repo: string; of: number };
} {
  const pr = entity !== undefined && "number" in entity ? entity : null;
  const repo = pr?.project ?? null;
  const queues = useOpQuery(contracts.queueShow, { repo: repo ?? "" }, { enabled: repo !== null });
  const queue = queues.data?.[0];
  const entry = queue?.entries.find((each) => each.pr.ref === pr?.ref);
  if (queue === undefined || entry === undefined) return {};
  return { entry, queue: { repo: queue.repo, of: queue.entries.length } };
}
