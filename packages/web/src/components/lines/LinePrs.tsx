import type { PullRequest, QueuedAt } from "@octotrack/core/schemas";
import { isReady, placeWords, prKind, pushedSince } from "../../lib/prs.ts";
import { Fact, Facts } from "../ui/Facts.tsx";
import { Link } from "../ui/Link.tsx";
import { List } from "../ui/List.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { Row } from "../ui/Row.tsx";
import { PrChecks } from "./PrChecks.tsx";

/** A review in a word or two; changes asked for in the warm tone, since they hold it up. */
function ReviewWord({ review }: { review: Exclude<PullRequest["review"], "none"> }) {
  if (review === "approved") return "approved";
  if (review === "requested") return "review requested";
  return <Fact tone="stuck">changes requested</Fact>;
}

/**
 * A line's pull requests still open, one row each, in the order given: each with the state its agent set, in its own
 * words, and its place in its repo's queue ("Fixing conflict · 1st in OCT"), who set it and why, and whether it was
 * pushed to since. Only one its agent says is ready is in the colour for what needs you. Each one's name,
 * owner/repo#number, leaves for GitHub, where it is merged (D20).
 */
export function LinePrs({
  prs,
  places,
}: {
  prs: readonly PullRequest[];
  /** Each queued one's place in its repo's queue, by ref. */
  places: Readonly<Record<string, QueuedAt>>;
}) {
  if (prs.length === 0) return null;
  return (
    <List>
      {prs.map((pr) => {
        const kind = prKind(pr);
        const place = places[pr.ref];
        return (
          <Row
            key={pr.ref}
            label={`${kind}: ${pr.title}`}
            kind={kind}
            tone={isReady(pr) ? "needs" : "none"}
            title={pr.title}
            facts={
              <Facts>
                {place === undefined ? "" : placeWords(place)}
                {/* Out to GitHub, where the pull request lives and is merged. */}
                <Link href={pr.url} external>
                  {pr.repo}#{pr.number}
                </Link>
                {pr.stateBy === null ? "" : `by ${pr.stateBy}`}
                {/* Ready, but still a draft on GitHub, which will not merge until it is marked ready for review. */}
                {isReady(pr) && pr.state === "draft" ? <Fact tone="stuck">draft</Fact> : ""}
                {/* Facts leave out only empty words, not a part that draws nothing, so those are left out here. */}
                {pr.checks === "none" ? "" : <PrChecks checks={pr.checks} />}
                {pr.review === "none" ? "" : <ReviewWord review={pr.review} />}
                {pushedSince(pr) ? <Fact tone="stuck">pushed to since</Fact> : ""}
              </Facts>
            }
            {...(pr.stateDetail === null || pr.stateDetail === ""
              ? {}
              : { note: <Markdown text={pr.stateDetail} inline /> })}
          />
        );
      })}
    </List>
  );
}
