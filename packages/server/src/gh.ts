import type {
  GithubMergeState,
  MergeMethod,
  PrChecks,
  PrInput,
  PrMergeable,
  PrReview,
  PrState,
} from "@octotrack/core";
import { z } from "zod";
import { childEnv } from "./env.ts";
import { runProcess } from "./spawn.ts";

const GH_FIELDS = [
  "number",
  "title",
  "body",
  "url",
  "state",
  "isDraft",
  "headRefName",
  "baseRefName",
  "headRefOid",
  "author",
  "additions",
  "deletions",
  "reviewDecision",
  "mergeable",
  "mergedAt",
  "closedAt",
  "updatedAt",
  "statusCheckRollup",
  "mergeStateStatus",
  "mergeCommit",
].join(",");

const RECENT_MS = 7 * 86_400_000;
const LIST_LIMITS: readonly { state: string; limit: number }[] = [
  { state: "open", limit: 50 },
  { state: "merged", limit: 20 },
  { state: "closed", limit: 10 },
];
const MAX_INDIVIDUAL_LOOKUPS = 20;
/** A busy repo answers in about six seconds. Past this it is stuck, and a stuck sync must not block all later ones. */
const DEFAULT_GH_TIMEOUT_MS = 30_000;
/** gh's JSON is read whole, and fifty pull requests with their bodies run to megabytes. */
const GH_OUTPUT_KEPT = 64 * 1024 * 1024;

function ghTimeoutMs(): number {
  const parsed = Number(process.env.OCTO_GH_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GH_TIMEOUT_MS;
}

const CheckItem = z.object({
  status: z.string().optional(),
  conclusion: z.string().nullable().optional(),
  state: z.string().optional(),
});

export const GhPr = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  url: z.string(),
  state: z.string(),
  isDraft: z.boolean(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  author: z.object({ login: z.string() }).nullable(),
  additions: z.number().int(),
  deletions: z.number().int(),
  reviewDecision: z.string().nullable(),
  mergeable: z.string().nullable(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  updatedAt: z.string(),
  statusCheckRollup: z.array(CheckItem).nullable(),
  mergeStateStatus: z.string().nullable().optional(),
  mergeCommit: z.object({ oid: z.string() }).nullable().optional(),
});
export type GhPr = z.infer<typeof GhPr>;

const FAILED: ReadonlySet<string> = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
]);

export function mapChecks(items: readonly z.infer<typeof CheckItem>[] | null): PrChecks {
  if (items === null || items.length === 0) return "none";
  const outcome = items.map((item) => item.conclusion ?? item.state ?? "");
  if (outcome.some((value) => FAILED.has(value))) return "failing";
  const stillRunning = items.some(
    (item) =>
      item.state === "PENDING" ||
      item.state === "EXPECTED" ||
      (item.status !== undefined && item.status !== "COMPLETED"),
  );
  return stillRunning ? "pending" : "passing";
}

function mapState(pr: GhPr): PrState {
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  return pr.isDraft ? "draft" : "open";
}

function mapReview(decision: string | null): PrReview {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes_requested";
  if (decision === "REVIEW_REQUIRED") return "requested";
  return "none";
}

function mapMergeable(mergeable: string | null): PrMergeable {
  if (mergeable === "MERGEABLE") return "clean";
  if (mergeable === "CONFLICTING") return "conflicting";
  return "unknown";
}

const MERGE_STATES: Readonly<Record<string, GithubMergeState>> = {
  CLEAN: "clean",
  UNSTABLE: "unstable",
  HAS_HOOKS: "has_hooks",
  BEHIND: "behind",
  BLOCKED: "blocked",
  DIRTY: "dirty",
  DRAFT: "draft",
};

/** GitHub's own word on whether it will merge it now; anything it has not worked out yet is not known, not guessed. */
function mapMergeState(status: string | null | undefined): GithubMergeState {
  return (status === null || status === undefined ? undefined : MERGE_STATES[status]) ?? "unknown";
}

export function mapGhPr(repo: string, pr: GhPr): PrInput {
  return {
    repo,
    number: pr.number,
    title: pr.title,
    body: pr.body ?? "",
    url: pr.url,
    state: mapState(pr),
    checks: mapChecks(pr.statusCheckRollup),
    review: mapReview(pr.reviewDecision),
    mergeable: mapMergeable(pr.mergeable),
    headRef: pr.headRefName,
    baseRef: pr.baseRefName,
    headSha: pr.headRefOid,
    author: pr.author?.login ?? "unknown",
    additions: pr.additions,
    deletions: pr.deletions,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    mergeState: mapMergeState(pr.mergeStateStatus),
    mergeSha: pr.mergeCommit?.oid ?? null,
  };
}

/**
 * Open PRs plus anything that finished recently. Old closed PRs are left out: a first sync of a busy repo would
 * otherwise bury the feed in history nobody needs to act on.
 */
export function selectRelevant(
  prs: readonly GhPr[],
  now: number,
  trackedOpen: readonly number[] = [],
): GhPr[] {
  return prs.filter(
    (pr) =>
      pr.state === "OPEN" || now - Date.parse(pr.updatedAt) < RECENT_MS || trackedOpen.includes(pr.number),
  );
}

/**
 * Runs gh on the bounded path every command the server runs takes: killed at its deadline, answered once it exits even
 * when a child it left holds the pipes, and never given an agent's name or the developer's presence.
 */
async function runGh(args: readonly string[]): Promise<string> {
  const limit = ghTimeoutMs();
  const ran = await runProcess(["gh", ...args], { env: childEnv(), deadlineMs: limit, keep: GH_OUTPUT_KEPT });
  if (ran.timedOut) throw new Error(`gh did not answer within ${limit}ms`);
  if (ran.code !== 0) throw new Error(ran.stderr.trim() || `gh exited with ${ran.code}`);
  return ran.stdout;
}

async function listByState(repo: string, state: string, limit: number): Promise<GhPr[]> {
  const stdout = await runGh([
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    state,
    "--limit",
    String(limit),
    "--json",
    GH_FIELDS,
  ]);
  const parsed: unknown = JSON.parse(stdout);
  return z.array(GhPr).parse(parsed);
}

async function viewOne(repo: string, number: number): Promise<GhPr> {
  const stdout = await runGh(["pr", "view", String(number), "--repo", repo, "--json", GH_FIELDS]);
  const parsed: unknown = JSON.parse(stdout);
  return GhPr.parse(parsed);
}

export interface RepoPrs {
  prs: PrInput[];
  /** Problems with single PRs. The rest of the repo still synced. */
  warnings: string[];
}

/**
 * Separate small requests rather than one large one: on a busy repo, asking GitHub for 100 PRs with their check
 * rollups times out with a 504. `trackedOpen` covers what the lists can miss: a PR we still think is open that has
 * fallen out of the window, for instance merged while this machine was asleep, would otherwise stay open forever. It
 * is applied however old it is, and one that cannot be found must not stop the rest of the repo from updating.
 */
export async function fetchRepoPrs(repo: string, trackedOpen: readonly number[] = []): Promise<RepoPrs> {
  let lists: GhPr[];
  try {
    lists = (
      await Promise.all(LIST_LIMITS.map(({ state, limit }) => listByState(repo, state, limit)))
    ).flat();
  } catch (error) {
    throw new Error(`gh failed for ${repo}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const seen = new Set(lists.map((pr) => pr.number));
  const unseen = trackedOpen.filter((number) => !seen.has(number));
  const missing = unseen.slice(0, MAX_INDIVIDUAL_LOOKUPS);
  const lookups = await Promise.allSettled(missing.map((number) => viewOne(repo, number)));
  const individually = lookups.flatMap((lookup) => (lookup.status === "fulfilled" ? [lookup.value] : []));
  const warnings = lookups.flatMap((lookup, index) =>
    lookup.status === "rejected"
      ? [
          `${repo}#${missing[index]}: ${lookup.reason instanceof Error ? lookup.reason.message : String(lookup.reason)}`,
        ]
      : [],
  );
  if (unseen.length > missing.length) {
    warnings.push(`${repo}: ${unseen.length - missing.length} tracked PRs could not be checked in this sync`);
  }
  const relevant = selectRelevant(lists, Date.now(), trackedOpen);
  return { prs: [...relevant, ...individually].map((pr) => mapGhPr(repo, pr)), warnings };
}

/**
 * Just these pull requests, one small request each: what the quick poll of entries marked ready asks, every 20 seconds
 * while any is (D20), rather than a whole sync. One that cannot be read is left for the next poll.
 */
export async function fetchPrsByNumber(repo: string, numbers: readonly number[]): Promise<PrInput[]> {
  const looked = await Promise.allSettled(numbers.map((number) => viewOne(repo, number)));
  return looked.flatMap((result) => (result.status === "fulfilled" ? [mapGhPr(repo, result.value)] : []));
}

/** Merges through gh with the repo's method. Throws with gh's own words when GitHub refuses. */
export async function mergeWithGh(repo: string, number: number, method: MergeMethod): Promise<void> {
  await runGh(["pr", "merge", String(number), "--repo", repo, `--${method}`]);
}

const CheckRuns = z.object({
  check_runs: z.array(
    z.object({ head_sha: z.string(), status: z.string(), conclusion: z.string().nullable() }),
  ),
});
const CombinedStatus = z.object({
  sha: z.string(),
  statuses: z.array(z.object({ state: z.string() })),
});

/** The checks on a branch's newest commit: check runs and commit statuses together, as GitHub shows them. */
export async function fetchBranchChecks(
  repo: string,
  branch: string,
  gh: (args: readonly string[]) => Promise<string> = runGh,
): Promise<{ sha: string | null; checks: PrChecks }> {
  const commit = `repos/${repo}/commits/${encodeURIComponent(branch)}`;
  // GitHub's most per page; its default of 30 would judge a repo with many checks on the first few.
  const [runs, status] = await Promise.all([
    gh(["api", `${commit}/check-runs?per_page=100`]).then((text) => CheckRuns.parse(JSON.parse(text))),
    gh(["api", `${commit}/status?per_page=100`]).then((text) => CombinedStatus.parse(JSON.parse(text))),
  ]);
  const items = [
    ...runs.check_runs.map((run) => ({
      status: run.status.toUpperCase(),
      conclusion: run.conclusion?.toUpperCase() ?? null,
    })),
    ...status.statuses.map((each) => ({ state: each.state.toUpperCase() })),
  ];
  return { sha: status.sha, checks: mapChecks(items) };
}
