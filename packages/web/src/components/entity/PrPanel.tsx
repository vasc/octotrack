import { githubVerdict, ordinal } from "@octotrack/core/merging";
import type { GithubVerdict, PullRequest, QueueEntry } from "@octotrack/core/schemas";
import type { ReactNode } from "react";
import { ageWords, clockTime } from "../../lib/format.ts";
import { PrStateKind } from "../prs/PrStateKind.tsx";
import { Mark, StatusBadge } from "../ui/Badge.tsx";
import { Facts } from "../ui/Facts.tsx";
import { Kind } from "../ui/Item.tsx";
import { Link } from "../ui/Link.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { Pairs, Stack } from "../ui/Pairs.tsx";
import { Icon } from "../ui/Icon.tsx";

/** When it was last synced, as words after Synced: "2 min ago", or "just now". */
function syncedWords(iso: string, now: number): string {
  const age = ageWords(iso, now);
  return age === "just now" ? age : `${age} ago`;
}

/** Whether GitHub will merge it now: only a refusal is said, with GitHub's reason; mergeable says nothing (D20). */
function githubWords(pr: PullRequest, verdict: GithubVerdict): ReactNode {
  if (pr.state !== "open" && pr.state !== "draft") return null;
  if (verdict.merges === "yes") return null;
  if (verdict.merges === "unknown") return "not known yet if it will merge";
  return (
    <>
      <Mark tone="warn" icon="alert" />
      won't merge it: <span>{verdict.reason}</span>
    </>
  );
}

/** The files it conflicts with main in and the merge that brought them, or GitHub's flag without file names. */
function conflictWords(pr: PullRequest): ReactNode {
  const base = pr.baseRef === "" ? "its base" : pr.baseRef;
  const words =
    pr.conflictFiles.length > 0
      ? `conflicts with ${base} in ${pr.conflictFiles.join(", ")}${pr.conflictSince === null ? "" : `, since ${pr.conflictSince} merged`}`
      : pr.mergeable === "conflicting"
        ? `conflicts with ${base}; ${pr.headRef} needs a rebase`
        : null;
  if (words === null) return null;
  return (
    <>
      <Mark tone="warn" icon="alert" />
      {words}
    </>
  );
}

/**
 * A pull request opened by its ref (D20, triage/Q-Entry): its state, where it lives, who opened it and how long ago,
 * and its size, in one row of facts; then the state its agent set and who set it, its place in its repo's queue, and
 * what Octotrack sees beside it: whether GitHub will merge it, conflicts and the merge that caused them, overlaps; then
 * what its author wrote. Who was told what, and every state and move, are in its activity under this.
 */
export function PrPanel({
  pr,
  now = Date.now(),
  stale,
  entry,
  queue,
}: {
  pr: PullRequest;
  now?: number;
  /** Sync has stopped for its repo: since when, and why. */
  stale?: { since: string; reason: string } | undefined;
  /** Its entry in its repo's queue, while it is queued. */
  entry?: QueueEntry | undefined;
  /** The queue it is in: its repo and how many are in it. */
  queue?: { repo: string; of: number } | undefined;
}) {
  const open = pr.state === "open" || pr.state === "draft";
  const state = pr.state.charAt(0).toUpperCase() + pr.state.slice(1);
  return (
    <Stack>
      <Facts>
        <Kind tone="none">{state}</Kind>
        <Link href={pr.url} external>
          {pr.repo}#{pr.number}
        </Link>
        {`by ${pr.author} · ${ageWords(pr.createdAt, now)}`}
        {`+${pr.additions} −${pr.deletions}`}
      </Facts>
      <Pairs
        pairs={[
          ["Merge", conflictWords(pr)],
          [
            "State",
            pr.stateKind === null && pr.stateLabel === null ? null : (
              <>
                <PrStateKind pr={pr} />
                {pr.stateBy === null ? "" : ` by ${pr.stateBy}`}
                {pr.stateAt === null ? "" : `, ${ageWords(pr.stateAt, now)}`}
              </>
            ),
          ],
          [
            "Queue",
            !open
              ? null
              : pr.queuedAt === null
                ? "not queued"
                : entry === undefined || queue === undefined
                  ? null
                  : `${ordinal(entry.place)} of ${queue.of} in ${queue.repo}'s queue`,
          ],
          ["GitHub", githubWords(pr, entry?.github ?? githubVerdict(pr))],
          ["Behind main", pr.behindBy === null || pr.behindBy === 0 ? null : `${pr.behindBy} commits`],
          [
            "Overlaps",
            entry === undefined || entry.overlaps.length === 0
              ? null
              : entry.overlaps.map((overlap) => `${overlap.with} in ${overlap.files.join(", ")}`).join("; "),
          ],
          ["Checks", pr.checks === "none" ? "none run" : <StatusBadge key="checks" value={pr.checks} />],
          ["Review", pr.review === "none" ? "none asked" : <StatusBadge key="review" value={pr.review} />],
          [
            "Branch",
            pr.baseRef === "" ? (
              pr.headRef
            ) : (
              <>
                {pr.headRef} <Icon name="arrow" /> {pr.baseRef}
              </>
            ),
          ],
          [
            "Synced",
            stale !== undefined
              ? `stale since ${clockTime(stale.since)}: ${stale.reason}`
              : pr.syncedAt === null || pr.syncedAt === ""
                ? null
                : syncedWords(pr.syncedAt, now),
          ],
        ]}
      />
      {pr.stateDetail === null || pr.stateDetail === "" ? null : <Markdown text={pr.stateDetail} />}
      {pr.body === "" ? null : <Markdown text={pr.body} />}
    </Stack>
  );
}
