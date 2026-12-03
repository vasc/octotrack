import type { QueueEntry } from "@octotrack/core/schemas";
import { isReady, prKind } from "../../lib/prs.ts";
import { Facts } from "../ui/Facts.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { NotDone } from "../ui/NotDone.tsx";
import { Row } from "../ui/Row.tsx";
import { GithubRefusal } from "./GithubRefusal.tsx";
import { MergeActions } from "./MergeActions.tsx";
import { PrStateKind } from "./PrStateKind.tsx";
import { QueueEntryFacts } from "./QueueEntryFacts.tsx";

/**
 * One entry of a repo's queue (D20): its place, its title, the state its agent set in its own words with its ref, line
 * and agent, the agent's detail, then what Octotrack sees beside it. One marked ready also has Open in GitHub and
 * Merge, and GitHub's reason when it won't merge it. A press on it opens it in the panel.
 */
export function QueueEntryRow({
  entry,
  merging,
  failed,
  onMerge,
  onOpen,
}: {
  entry: QueueEntry;
  /** The Merge button was pressed and has not answered yet. */
  merging: boolean;
  /** Why the last Merge did not merge it, or null. */
  failed: string | null;
  onMerge(ref: string): void;
  onOpen(ref: string): void;
}) {
  const { pr } = entry;
  const ready = isReady(pr);
  return (
    <Row
      label={`${prKind(pr)}: ${pr.title}`}
      lead={entry.place}
      title={pr.title}
      kind={<PrStateKind pr={pr} />}
      facts={
        <Facts>
          {pr.ref}
          {entry.line ?? ""}
          {entry.agent ?? ""}
        </Facts>
      }
      {...(pr.stateDetail === null || pr.stateDetail === ""
        ? {}
        : { note: <Markdown text={pr.stateDetail} inline links={false} /> })}
      {...(ready ? { trailing: <MergeActions entry={entry} merging={merging} onMerge={onMerge} /> } : {})}
      onPress={() => onOpen(pr.ref)}
    >
      <QueueEntryFacts entry={entry} />
      {ready ? <GithubRefusal github={entry.github} told={entry.refusalTold} /> : null}
      {failed === null ? null : <NotDone>{failed}</NotDone>}
    </Row>
  );
}
