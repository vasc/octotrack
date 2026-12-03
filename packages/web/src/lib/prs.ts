import { ordinal } from "@octotrack/core/merging";
import type { PullRequest, QueuedAt, Told } from "@octotrack/core/schemas";

/** Pushed to after its agent set its state: what was judged is not what is there now (D14, D20). */
export function pushedSince(pr: PullRequest): boolean {
  return pr.stateSha !== null && pr.stateSha !== "" && pr.headSha !== "" && pr.headSha !== pr.stateSha;
}

/** What a pull request is, as its row names it first: its agent's own words for its state, else what GitHub says. */
export function prKind(pr: PullRequest): string {
  if (pr.stateLabel !== null && pr.stateLabel !== "") return pr.stateLabel;
  if (pr.stateKind === "ready") return "Ready to merge";
  if (pr.queuedAt !== null) return "Queued";
  return pr.state === "draft" ? "Draft" : "Pull request";
}

/** Its agent says it is ready to merge: the one state that goes to the developer, in the colour for what needs you. */
export function isReady(pr: PullRequest): boolean {
  return pr.stateKind === "ready";
}

/** Where it stands in its repo's queue, as a line's peek says it: "1st in OCT". */
export function placeWords(place: QueuedAt): string {
  return `${ordinal(place.place)} in ${place.repo}`;
}

/**
 * Who was told, in a sentence, from what was recorded when they were: an agent, the inbox of a line nobody has taken,
 * or nobody. Never inferred from who would be told, so the dashboard never says someone heard what they did not.
 */
export function toldWords(told: Told | null): string {
  if (told === null) return "No agent has been told.";
  if (told.to !== null) return `${told.to} was told.`;
  return `It waits in ${told.line ?? "its line"}'s inbox for whoever takes the line.`;
}
