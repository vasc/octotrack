import type { PullRequest } from "@octotrack/core/schemas";
import { clockTime } from "../../lib/format.ts";
import { prKind } from "../../lib/prs.ts";
import { Facts } from "../ui/Facts.tsx";
import { Row } from "../ui/Row.tsx";

/**
 * A pull request of a repo that is not in its queue: an open one not queued, with what it is and who opened it, or one
 * merged today, with when. A press on it opens it in the panel.
 */
export function OtherPrRow({ pr, onOpen }: { pr: PullRequest; onOpen(ref: string): void }) {
  const merged = pr.state === "merged";
  const kind = merged ? "Merged" : prKind(pr);
  return (
    <Row
      label={`${kind}: ${pr.title}`}
      title={pr.title}
      kind={kind}
      tone="none"
      facts={
        <Facts>
          {pr.ref}
          {merged && pr.mergedAt !== null ? clockTime(pr.mergedAt) : ""}
          {pr.author}
        </Facts>
      }
      onPress={() => onOpen(pr.ref)}
    />
  );
}
