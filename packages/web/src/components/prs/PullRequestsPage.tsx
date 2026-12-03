import { usePullRequests } from "../../hooks/usePullRequests.ts";
import { useSyncOnFocus } from "../../hooks/useSyncOnFocus.ts";
import { openEntity } from "../../lib/router.ts";
import { Loaded } from "../ui/Loaded.tsx";
import { Notice } from "../ui/Notice.tsx";
import { Page } from "../ui/Page.tsx";
import { RepoQueueSection } from "./RepoQueueSection.tsx";

/**
 * Pull requests (D20, triage/Q-Queue): each repo's merge queue in the order its agents keep, then what is not queued
 * and what merged today. The developer merges what the agents say is ready, in GitHub or with Merge; coming back here
 * syncs the repos shown, so a merge made in GitHub shows at once.
 */
export function PullRequestsPage() {
  const p = usePullRequests();
  const shown = (p.queues.data ?? []).filter(
    (queue) => queue.github !== null || queue.entries.length > 0 || queue.open.length > 0,
  );
  useSyncOnFocus(shown.flatMap((queue) => (queue.github === null ? [] : [queue.github])));
  return (
    <Page
      title="Pull requests"
      subtitle="One queue per repo. Agents order it and say each one's state; you merge what they say is ready."
    >
      <Loaded
        loaded={p.queues.data !== undefined}
        error={p.queues.error}
        what="the merge queues"
        onRetry={() => void p.queues.refetch()}
        at={p.queues.dataUpdatedAt}
      >
        {shown.length === 0 ? (
          <Notice title="No repo names a GitHub repo yet" command="octo project update OCT --repo owner/name">
            A repo's pull requests, and its merge queue, show here once it names its repo on GitHub.
          </Notice>
        ) : (
          shown.map((queue) => (
            <RepoQueueSection
              key={queue.repo}
              queue={queue}
              merging={p.merging}
              failures={p.failures}
              onMerge={p.merge}
              onOpen={(ref) => openEntity(ref)}
            />
          ))
        )}
      </Loaded>
    </Page>
  );
}
