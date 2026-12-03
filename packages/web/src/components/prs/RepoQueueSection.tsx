import type { RepoQueue } from "@octotrack/core/schemas";
import { Facts } from "../ui/Facts.tsx";
import { List } from "../ui/List.tsx";
import { Code, Note } from "../ui/Note.tsx";
import { Section } from "../ui/Section.tsx";
import { OtherPrRow } from "./OtherPrRow.tsx";
import { QueueEntryRow } from "./QueueEntryRow.tsx";
import { QueueStanding } from "./QueueStanding.tsx";

/**
 * One repo's part of the Pull requests page (D20): what is true of its queue, held first; the queue in the order its
 * agents keep; then its open pull requests not queued, and those merged today.
 */
export function RepoQueueSection({
  queue,
  merging,
  failures,
  onMerge,
  onOpen,
}: {
  queue: RepoQueue;
  /** The pull request whose Merge has not answered yet, or null. */
  merging: string | null;
  /** Why a Merge did not merge, by pull request. */
  failures: Readonly<Record<string, string>>;
  onMerge(ref: string): void;
  onOpen(ref: string): void;
}) {
  const said = queue.entries.filter((entry) => entry.pr.stateKind === "ready").length;
  return (
    <Section
      title={queue.repo}
      aside={
        <Facts>
          {queue.github ?? ""}
          {`${queue.entries.length} in the queue`}
          {said === 0 ? "" : `${said} said ready`}
          {said === 0 ? "" : `${queue.willMerge} GitHub will merge`}
          {queue.mergedToday.length === 0 ? "" : `${queue.mergedToday.length} merged today`}
          {queue.held === null ? "" : "held"}
        </Facts>
      }
    >
      <QueueStanding queue={queue} />
      {queue.entries.length === 0 ? (
        <Note>
          Nothing in the queue. An agent adds its pull request with <Code>octo queue add PR-n</Code>, or says
          it is ready with <Code>octo pr ready PR-n</Code>.
        </Note>
      ) : (
        <List>
          {queue.entries.map((entry) => (
            <QueueEntryRow
              key={entry.pr.ref}
              entry={entry}
              merging={merging === entry.pr.ref}
              failed={failures[entry.pr.ref] ?? null}
              onMerge={onMerge}
              onOpen={onOpen}
            />
          ))}
        </List>
      )}
      {queue.open.length === 0 ? null : (
        <Section title="Not queued" count={queue.open.length}>
          <List>
            {queue.open.map((pr) => (
              <OtherPrRow key={pr.ref} pr={pr} onOpen={onOpen} />
            ))}
          </List>
        </Section>
      )}
      {queue.mergedToday.length === 0 ? null : (
        <Section title="Merged today" count={queue.mergedToday.length}>
          <List>
            {queue.mergedToday.map((pr) => (
              <OtherPrRow key={pr.ref} pr={pr} onOpen={onOpen} />
            ))}
          </List>
        </Section>
      )}
    </Section>
  );
}
