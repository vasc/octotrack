import type { PullRequest } from "@octotrack/core/schemas";
import { isReady, prKind } from "../../lib/prs.ts";
import { Mark } from "../ui/Badge.tsx";
import type { IconName } from "../ui/Icon.tsx";
import { Kind } from "../ui/Item.tsx";

const MARKS: Readonly<Record<NonNullable<PullRequest["stateKind"]>, IconName>> = {
  ready: "dot",
  working: "half",
  waiting: "ring",
  blocked: "alert",
};

/**
 * The state its agent set, as a small glyph for its kind and the agent's own words: a dot for ready, in the colour for
 * what needs you, a half circle for working, a ring for waiting, a triangle for blocked. Octotrack reads only the kind.
 */
export function PrStateKind({ pr }: { pr: PullRequest }) {
  const words = prKind(pr);
  if (pr.stateKind === null) return <Kind tone="none">{words}</Kind>;
  return (
    <>
      <Mark
        tone={isReady(pr) ? "attention" : pr.stateKind === "blocked" ? "warn" : "neutral"}
        icon={MARKS[pr.stateKind]}
      />
      <Kind tone={isReady(pr) ? "needs" : "none"}>{words}</Kind>
    </>
  );
}
