import type { RepoQueue, Told } from "@octotrack/core/schemas";
import { clockTime } from "../../lib/format.ts";
import { toldWords } from "../../lib/prs.ts";
import { Callout } from "../ui/Callout.tsx";
import { Code } from "../ui/Note.tsx";

/** Who heard main is red, as recorded; whoever did decides whether to hold the queue. */
function toldOfRed(told: Told | null): string {
  return told === null ? toldWords(null) : `${toldWords(told)} Holding the queue is its call.`;
}

/**
 * What is true of a whole queue, before its entries (D20): held by an agent, who and why, first; main's checks failing
 * since the last merge, and whose merge that was; the after-merge command failing, with the end of what it said.
 */
export function QueueStanding({ queue }: { queue: RepoQueue }) {
  const { held, main, afterMergeRun } = queue;
  return (
    <>
      {held === null ? null : (
        <Callout tone="quiet" lead={`Held by ${held.by}, ${clockTime(held.at)}:`}>{`“${held.why}”`}</Callout>
      )}
      {main.checks !== "failing" ? null : (
        <Callout tone="warn" mark="alert" lead="Main's checks fail">
          {main.lastMerged === null ? "." : `since ${main.lastMerged} merged. ${toldOfRed(main.failingTold)}`}
        </Callout>
      )}
      {afterMergeRun === null || afterMergeRun.exitCode === 0 ? null : (
        <Callout tone="warn" mark="alert" lead="The after-merge command failed:">
          {`it exited with ${afterMergeRun.exitCode}${afterMergeRun.pr === null ? "" : ` after ${afterMergeRun.pr} merged`}. `}
          <Code>{afterMergeRun.output.trim().split("\n").slice(-3).join("\n")}</Code>
        </Callout>
      )}
    </>
  );
}
