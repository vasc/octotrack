import type { GithubVerdict, PullRequest } from "./schemas.ts";

/** Words for a merge queue (D20) that the server, the CLI and the dashboard all say the same way. */

/** 1st, 2nd, 3rd, 4th, 11th, 21st: a place in a merge queue, as people say it. */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  const suffix = n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

/** GitHub's word on merging it now, with its reason when it refuses; mergeable carries no reason (D20). */
export function githubVerdict(pr: Pick<PullRequest, "mergeState" | "review" | "checks">): GithubVerdict {
  const no = (reason: string): GithubVerdict => ({ merges: "no", reason });
  switch (pr.mergeState) {
    case "clean":
    case "unstable":
    case "has_hooks":
      return { merges: "yes", reason: null };
    case "unknown":
      return { merges: "unknown", reason: "GitHub is still working it out" };
    case "behind":
      return no("The branch is behind main, and a branch rule requires it up to date");
    case "dirty":
      return no("It conflicts with main");
    case "draft":
      return no("It is still a draft");
    case "blocked":
      if (pr.review === "requested") return no("An approving review is required");
      if (pr.review === "changes_requested") return no("A reviewer asked for changes");
      if (pr.checks !== "passing") return no("Required checks fail or have not run");
      return no("A branch rule blocks it");
  }
}
