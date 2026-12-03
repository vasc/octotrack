import {
  type Caller,
  contracts,
  githubVerdict,
  type MergeMethod,
  type PrChecks,
  type PrInput,
  type PullRequest,
  parseRepoPrRef,
  type RepoQueue,
  type Tracker,
} from "@octotrack/core";
import { type FoundConflicts, findConflicts, gitRunner, type OpenPr } from "./conflicts.ts";
import { childEnv } from "./env.ts";
import { fetchBranchChecks, fetchPrsByNumber, mergeWithGh } from "./gh.ts";
import { runProcess } from "./spawn.ts";

/**
 * The server's side of a repo's merge queue (D20): it notices a merge at once, checks the rest of the queue against the
 * new main in the repo's recorded checkout, runs the repo's after-merge command, watches main's checks, and merges when
 * the developer presses Merge. GitHub cannot call a laptop (D11), so a quick poll of only the entries marked ready, and
 * a sync when the dashboard regains focus, stand in for a webhook.
 */

const GITHUB: Caller = { actor: "github", channel: "cli", system: true };
const OCTOTRACK: Caller = { actor: "octotrack", channel: "cli", system: true };
/** Main's checks after a merge settle in minutes; past this, the watch ends whatever they say. */
const MAIN_WATCH_MS = 45 * 60_000;
/** An after-merge command such as a deploy may take a while, but never forever. */
const AFTER_MERGE_DEADLINE_MS = 15 * 60_000;
/** The end of an after-merge command's output is what says how it went. */
const OUTPUT_KEPT = 16_000;

export interface MergeQueueDeps {
  tracker: Tracker;
  fetchPrs?: (repo: string, numbers: readonly number[]) => Promise<PrInput[]>;
  merge?: (repo: string, number: number, method: MergeMethod) => Promise<void>;
  branchChecks?: (repo: string, branch: string) => Promise<{ sha: string | null; checks: PrChecks }>;
  conflicts?: (
    checkout: string,
    base: string,
    prs: readonly OpenPr[],
    queued: readonly string[],
  ) => Promise<FoundConflicts | null>;
  run?: (argv: readonly string[], cwd: string) => Promise<{ exitCode: number; output: string }>;
  now?: () => number;
}

export interface MergeResult {
  ref: string;
  merged: boolean;
  message: string;
}

export interface MergeQueue {
  /** A sync saw these pull requests of a GitHub repo merge: their follow-up starts, and is not waited for. */
  merged(repo: string, refs: readonly string[]): void;
  /**
   * The quick poll: whatever the queues are still owed (a merge's follow-up, a conflict check), entries marked ready,
   * and main's checks after a merge. Follow-ups and checks it starts run on their own; it does not wait for them.
   */
  poll(): Promise<void>;
  /** The Merge button: the developer's, never automatic. Answers once GitHub has merged, not after the follow-up. */
  merge(ref: string): Promise<MergeResult>;
  /** Checks every queue once, as at the server's start: whatever changed while it was down is found. */
  recheck(): void;
  /** Resolves once the follow-ups and checks started so far have finished. */
  settled(): Promise<void>;
}

async function runAfterMerge(
  argv: readonly string[],
  cwd: string,
): Promise<{ exitCode: number; output: string }> {
  const ran = await runProcess(argv, { cwd, env: childEnv(), deadlineMs: AFTER_MERGE_DEADLINE_MS });
  return { exitCode: ran.code, output: `${ran.stdout}${ran.stderr === "" ? "" : `\n${ran.stderr}`}` };
}

function mostCommon(values: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | null = null;
  for (const [value, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = value;
  return best;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createMergeQueue(deps: MergeQueueDeps): MergeQueue {
  const { tracker } = deps;
  const fetchPrs = deps.fetchPrs ?? fetchPrsByNumber;
  const mergeOnGithub = deps.merge ?? mergeWithGh;
  const branchChecks = deps.branchChecks ?? fetchBranchChecks;
  const git = gitRunner();
  const conflicts =
    deps.conflicts ?? ((dir, base, prs, queued) => findConflicts(git, dir, base, prs, queued));
  const run = deps.run ?? runAfterMerge;
  const now = deps.now ?? Date.now;

  /** Main's checks being watched after a merge, by repo key, until they settle or the watch's deadline. */
  const watching = new Map<string, { github: string; branch: string; until: number; seen: string | null }>();
  /** One piece of work at a time per repo, so two checks never share a checkout. */
  const chains = new Map<string, Promise<void>>();
  let polling = false;

  /** Runs after whatever this repo already has under way; never rejects, since nothing waits on it but settled(). */
  const serially = (key: string, work: () => Promise<void>): Promise<void> => {
    const next = (chains.get(key) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => console.error(`[merge-queue] ${key}: ${messageOf(error)}`));
    chains.set(key, next);
    return next;
  };
  /** Follow-ups and checks started and not finished, so the poll never starts the same one twice. */
  const started = new Set<string>();
  const once = (key: string, work: () => Promise<void>): void => {
    if (started.has(key)) return;
    started.add(key);
    void serially(key.split(" ")[0] ?? key, work).finally(() => started.delete(key));
  };

  const queueOf = (repo: string): RepoQueue | null => {
    try {
      return tracker.call(contracts.queueShow, { repo }, OCTOTRACK)[0] ?? null;
    } catch {
      return null;
    }
  };

  const checkoutOf = (key: string): string | null =>
    tracker.call(contracts.projectList, {}, OCTOTRACK).find((card) => card.project.ref === key)?.project
      .checkout ?? null;

  const baseOf = (prs: readonly PullRequest[]): string =>
    mostCommon(prs.map((pr) => pr.baseRef).filter((base) => base !== "")) ?? "main";

  /**
   * Checks a repo's open pull requests against main in its recorded checkout. With none, or a git that cannot check
   * (older than 2.38, offline, main not fetched), it says so, and GitHub's flag speaks for conflicts instead. Either
   * way the facts answer the check that was owed when it started, and name the merge they follow.
   */
  const checkConflicts = async (queue: RepoQueue, since: string | null): Promise<void> => {
    const checked = queue.owed.check;
    const checkout = checkoutOf(queue.repo);
    let found: FoundConflicts | null = null;
    if (checkout !== null) {
      const open = [...queue.entries.map((entry) => entry.pr), ...queue.open];
      const base = baseOf(open);
      const prs = open
        .filter((pr) => (pr.baseRef === "" || pr.baseRef === base) && pr.headSha !== "")
        .map((pr) => ({ ref: pr.ref, number: pr.number, headSha: pr.headSha }));
      try {
        found = await conflicts(
          checkout,
          base,
          prs,
          queue.entries.map((entry) => entry.pr.ref),
        );
      } catch (error) {
        console.error(`[merge-queue] ${queue.repo}: the conflict check failed: ${messageOf(error)}`);
      }
    }
    tracker.call(
      contracts.queueFacts,
      found === null
        ? { repo: queue.repo, source: "github", since, prs: [], checked }
        : { repo: queue.repo, source: "git", since, prs: found.prs, overlaps: found.overlaps, checked },
      OCTOTRACK,
    );
  };

  const afterMerge = async (queue: RepoQueue, ref: string): Promise<void> => {
    const command = queue.settings.afterMerge;
    if (command === null) return;
    const ran = await run(command.argv, command.in);
    tracker.call(
      contracts.queueAfterMerge,
      { repo: queue.repo, pr: ref, exitCode: ran.exitCode, output: ran.output.slice(-OUTPUT_KEPT) },
      OCTOTRACK,
    );
  };

  /**
   * A merge's follow-up: the rest checked against the new main, the after-merge command, main's checks watched. What
   * the queue owes is read inside the chain, so a merge seen twice, by a sync and by the poll, is followed up once.
   */
  const followUp = (key: string, ref: string): void =>
    once(`${key} follow ${ref}`, async () => {
      const current = queueOf(key);
      if (current === null || current.owed.followUp !== ref) return;
      await checkConflicts(current, ref);
      await afterMerge(current, ref);
      const branch = current.mergedToday.find((pr) => pr.ref === ref)?.baseRef || "main";
      if (current.github !== null) {
        watching.set(current.repo, {
          github: current.github,
          branch,
          until: now() + MAIN_WATCH_MS,
          seen: null,
        });
      }
    });

  /** A conflict check something asked for, or the one at start. */
  const check = (key: string): void =>
    once(`${key} check`, async () => {
      const current = queueOf(key);
      if (current !== null) await checkConflicts(current, null);
    });

  const merged: MergeQueue["merged"] = (repo) => {
    const queue = queueOf(repo);
    if (queue !== null && queue.owed.followUp !== null) followUp(queue.repo, queue.owed.followUp);
  };

  /** Reports what GitHub says of these pull requests, and starts whatever a merge among them sets off. */
  const record = (repo: string, prs: readonly PrInput[]): string[] => {
    if (prs.length === 0) return [];
    const outcome = tracker.call(contracts.prSync, { prs: [...prs] }, GITHUB);
    if (outcome.merged.length > 0) merged(repo, outcome.merged);
    return outcome.merged;
  };

  const watchMain = async (): Promise<void> => {
    for (const [key, watch] of watching) {
      if (now() > watch.until) {
        watching.delete(key);
        continue;
      }
      const main = await branchChecks(watch.github, watch.branch);
      const seen = `${main.sha ?? ""} ${main.checks}`;
      if (seen !== watch.seen) {
        tracker.call(
          contracts.queueFacts,
          { repo: key, source: checkoutOf(key) === null ? "github" : "git", since: null, prs: [], main },
          OCTOTRACK,
        );
        watch.seen = seen;
      }
      if (main.checks === "passing" || main.checks === "failing") watching.delete(key);
    }
  };

  const poll: MergeQueue["poll"] = async () => {
    if (polling) return;
    polling = true;
    try {
      for (const queue of tracker.call(contracts.queueShow, {}, OCTOTRACK)) {
        if (queue.owed.followUp !== null) followUp(queue.repo, queue.owed.followUp);
        else if (queue.owed.check !== null) check(queue.repo);
        if (queue.github === null) continue;
        const ready = queue.entries
          .filter((entry) => entry.pr.stateKind === "ready")
          .map((entry) => entry.pr.number);
        if (ready.length === 0) continue;
        try {
          record(queue.github, await fetchPrs(queue.github, ready));
        } catch (error) {
          console.error(`[merge-queue] ${queue.github}: ${messageOf(error)}`);
        }
      }
      await watchMain();
    } finally {
      polling = false;
    }
  };

  const findPr = (ref: string): PullRequest | null => {
    const byNumber = parseRepoPrRef(ref);
    const query = byNumber === null ? `ref:${ref}` : `repo:${byNumber.repo}`;
    const cards = tracker.call(contracts.prList, { query, limit: 1000 }, OCTOTRACK);
    const card =
      byNumber === null
        ? cards[0]
        : cards.find(
            (each) =>
              each.pr.number === byNumber.number &&
              each.pr.repo.toLowerCase() === byNumber.repo.toLowerCase(),
          );
    return card?.pr ?? null;
  };

  const merge: MergeQueue["merge"] = async (ref) => {
    const pr = findPr(ref);
    if (pr === null) return { ref, merged: false, message: `Nothing found for ${ref}` };
    if (pr.state !== "open" && pr.state !== "draft") {
      return { ref: pr.ref, merged: false, message: `${pr.ref} is ${pr.state}` };
    }
    const verdict = githubVerdict(pr);
    if (verdict.merges === "no") {
      return { ref: pr.ref, merged: false, message: `GitHub won't merge it: ${verdict.reason ?? ""}` };
    }
    const method = (pr.project === null ? null : queueOf(pr.project))?.settings.mergeMethod ?? "squash";
    try {
      await mergeOnGithub(pr.repo, pr.number, method);
    } catch (error) {
      return { ref: pr.ref, merged: false, message: `gh could not merge it: ${messageOf(error)}` };
    }
    // GitHub has merged it, whatever happens next: a failure to read it back leaves the next sync to see it.
    try {
      record(pr.repo, await fetchPrs(pr.repo, [pr.number]));
    } catch (error) {
      return {
        ref: pr.ref,
        merged: true,
        message: `Merged with ${method}; reading it back from GitHub failed, so the next sync will see it: ${messageOf(error)}`,
      };
    }
    return { ref: pr.ref, merged: true, message: `Merged with ${method}.` };
  };

  const recheck: MergeQueue["recheck"] = () => {
    for (const queue of tracker.call(contracts.queueShow, {}, OCTOTRACK)) {
      if (queue.owed.followUp !== null) followUp(queue.repo, queue.owed.followUp);
      else check(queue.repo);
    }
  };

  const settled: MergeQueue["settled"] = async () => {
    // Work may start more work in its chain; wait until no chain changes under us.
    for (;;) {
      const pending = [...chains.values()];
      await Promise.all(pending);
      if ([...chains.values()].every((chain) => pending.includes(chain))) return;
    }
  };

  return { merged, poll, merge, recheck, settled };
}
