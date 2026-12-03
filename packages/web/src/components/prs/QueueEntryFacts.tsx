import type { QueueEntry } from "@octotrack/core/schemas";
import { isReady } from "../../lib/prs.ts";
import { Fact, Facts } from "../ui/Facts.tsx";
import { PrChecks } from "../lines/PrChecks.tsx";

/** Where it stands against main: behind by so many, up to date, or not known. */
function behindWords(behindBy: number | null): string {
  if (behindBy === null) return "";
  return behindBy === 0 ? "up to date" : `behind main by ${behindBy}`;
}

/**
 * What Octotrack sees of an entry for itself, beside the state its agent set and never in place of it (D20): checks,
 * how far behind main, conflicts and the merge that brought them, overlaps with other entries, size, the issues it
 * closes, a push since its state was set. GitHub's refusal of one not marked ready is one quiet fact among them; of one
 * marked ready it is said louder, under these. Mergeable is the default and says nothing.
 */
export function QueueEntryFacts({ entry }: { entry: QueueEntry }) {
  const { pr } = entry;
  const conflicts =
    pr.conflictFiles.length > 0
      ? `conflicts with main${pr.conflictSince === null ? "" : ` since ${pr.conflictSince} merged`}: ${pr.conflictFiles.join(", ")}`
      : pr.mergeable === "conflicting"
        ? "conflicts with main, GitHub says"
        : "";
  return (
    <Facts>
      {pr.checks === "none" ? "" : <PrChecks checks={pr.checks} />}
      {behindWords(pr.behindBy)}
      {conflicts === "" ? "" : <Fact tone="stuck">{conflicts}</Fact>}
      {entry.overlaps.map((overlap) => (
        <Fact key={overlap.with} tone="stuck">
          will conflict with {overlap.with} in {overlap.files.join(", ")}
        </Fact>
      ))}
      {`+${pr.additions} −${pr.deletions}`}
      {entry.issues.length === 0 ? "" : `closes ${entry.issues.join(", ")}`}
      {entry.pushedSince ? <Fact tone="stuck">pushed to since</Fact> : ""}
      {entry.github.merges === "no" && !isReady(pr) ? (
        <Fact tone="stuck">GitHub won't merge it: {entry.github.reason ?? ""}</Fact>
      ) : (
        ""
      )}
      {entry.github.merges === "unknown" && isReady(pr) ? "not known yet if GitHub will merge it" : ""}
    </Facts>
  );
}
