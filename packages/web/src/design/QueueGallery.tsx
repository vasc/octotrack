import { PrPanel } from "../components/entity/PrPanel.tsx";
import { LinePrs } from "../components/lines/LinePrs.tsx";
import { QueueEntryRow } from "../components/prs/QueueEntryRow.tsx";
import { RepoQueueSection } from "../components/prs/RepoQueueSection.tsx";
import { ButtonLink } from "../components/ui/Button.tsx";
import { List } from "../components/ui/List.tsx";
import { DesignSection, Example } from "./Example.tsx";
import { pr, queueEntry, repoQueue } from "./fixtures.ts";

const AT = "2026-11-07T10:00:00.000Z";

const fixing = queueEntry({
  place: 1,
  line: "L-7",
  agent: "owl",
  pr: pr({
    ref: "PR-90",
    number: 90,
    title: "Split line ranks out of the store",
    stateKind: "working",
    stateLabel: "Fixing conflict",
    stateDetail: "merging main in; the rank columns moved, mine go on top",
    stateBy: "owl",
    stateAt: AT,
    queuedAt: AT,
    conflictFiles: ["src/store.ts"],
    conflictSince: "PR-86",
  }),
});

const ready = queueEntry({
  place: 2,
  line: "L-12",
  agent: "fox",
  issues: ["OCT-41"],
  pr: pr({
    ref: "PR-88",
    number: 88,
    title: "Line peek shows each pull request's place",
    stateKind: "ready",
    stateLabel: "Ready to merge",
    stateDetail: "up to date with main and green; covered by the line panel tests",
    stateBy: "fox",
    stateAt: AT,
    queuedAt: AT,
    behindBy: 0,
    additions: 120,
    deletions: 18,
  }),
});

const refused = queueEntry({
  ...ready,
  place: 3,
  pr: { ...ready.pr, ref: "PR-91", number: 91, title: "Queue notices on every CLI reply", behindBy: 3 },
  github: { merges: "no", reason: "The branch is behind main, and a branch rule requires it up to date" },
  refusalTold: { to: "fox", line: null, at: AT },
});

const waiting = queueEntry({
  place: 4,
  line: "L-7",
  agent: "wren",
  overlaps: [{ with: "PR-90", files: ["store.ts"] }],
  pr: pr({
    ref: "PR-93",
    number: 93,
    title: "Conflict checks in the recorded checkout",
    stateKind: "waiting",
    stateLabel: "Waiting for PR-90",
    stateBy: "wren",
    queuedAt: AT,
  }),
});

const blocked = queueEntry({
  place: 2,
  line: "L-54",
  agent: "panel-widgets",
  pr: pr({
    ref: "PR-17",
    number: 17,
    title: "Wall-mount keyhole slots",
    stateKind: "blocked",
    stateLabel: "Needs a printed test",
    stateDetail: "I filed you PANEL-4 to print the slot test; I'll say ready after",
    stateBy: "panel-widgets",
    queuedAt: AT,
  }),
});

const row = { merging: false, failed: null, onMerge: () => {}, onOpen: () => {} };
const section = { merging: null, failures: {}, onMerge: () => {}, onOpen: () => {} };

/** The merge queue (D20): its entries in every state, a repo's whole section, an entry in the panel, a line's peek. */
export function QueueGallery() {
  return (
    <DesignSection title="Merge queue">
      <Example label="A repo's queue, then not queued and merged today">
        <RepoQueueSection
          queue={repoQueue({
            github: "acme/octotrack",
            entries: [fixing, ready, refused, waiting],
            open: [
              pr({ ref: "PR-95", number: 95, title: "Phone layout for the line panel", state: "draft" }),
            ],
            mergedToday: [
              pr({
                ref: "PR-86",
                number: 86,
                title: "Line inbox replaces the decision inbox",
                state: "merged",
                mergedAt: AT,
              }),
            ],
            willMerge: 1,
          })}
          {...section}
        />
      </Example>
      <Example label="Held, with main red and a failed after-merge command">
        <RepoQueueSection
          queue={repoQueue({
            repo: "PANEL",
            github: "acme/homepanel",
            held: {
              by: "panel-widgets",
              at: AT,
              why: "main's checks fail since PR-15 merged; fixing it in PR-18",
            },
            main: {
              checks: "failing",
              sha: "m15",
              lastMerged: "PR-15",
              lastMergedAt: AT,
              failingTold: { to: "panel-widgets", line: null, at: AT },
            },
            afterMergeRun: { pr: "PR-15", at: AT, exitCode: 1, output: "deploy: could not reach the panel" },
            entries: [blocked],
          })}
          {...section}
        />
      </Example>
      <Example label="An empty queue">
        <RepoQueueSection queue={repoQueue()} {...section} />
      </Example>
      <Example label="Merging, and a merge that did not happen">
        <List>
          <QueueEntryRow entry={ready} {...row} merging />
          <QueueEntryRow
            entry={refused}
            {...row}
            failed="gh could not merge it: the base branch policy prohibits the merge"
          />
        </List>
      </Example>
      <Example label="An entry in the panel">
        <PrPanel pr={refused.pr} entry={refused} queue={{ repo: "OCT", of: 5 }} now={Date.parse(AT)} />
      </Example>
      <Example label="A line's pull requests, with their places">
        <LinePrs
          prs={[fixing.pr, waiting.pr]}
          places={{ "PR-90": { repo: "OCT", place: 1, of: 4 }, "PR-93": { repo: "OCT", place: 4, of: 4 } }}
        />
      </Example>
      <Example label="ButtonLink">
        <ButtonLink variant="primary" href="https://github.com/acme/app/pull/88">
          Open in GitHub
        </ButtonLink>
      </Example>
    </DesignSection>
  );
}
