import { z } from "zod";
import { contracts } from "../contracts.ts";
import { notFound, OctoError } from "../errors.ts";
import { githubVerdict, ordinal } from "../merging.ts";
import { normalizeRef, parseRepoPrRef } from "../refs.ts";
import {
  type Issue,
  MergeMethod,
  PrChecks,
  type PrStateKind,
  type Project,
  type PullRequest,
  type QueuedAt,
  type QueueEntry,
  type QueueOverlap,
  type QueuePlace,
  type RepoQueue,
  type Told,
} from "../schemas.ts";
import { addNotice, claimOn, claimsOn } from "../store/agents.ts";
import { applyPatch, emit, nextNumber } from "../store/common.ts";
import { type Ctx, one, rows } from "../store/context.ts";
import { getIssue, getPr, getPrByNumber, getProject } from "../store/entities.ts";
import { addToInbox } from "../store/inbox.ts";
import { PrRow, ProjectRow } from "../store/rows.ts";
import { bind } from "./bind.ts";
import { requireServer } from "./developer.ts";

/** A repo's merge queue (D20): agents order it among themselves, and the developer merges what they say is ready. */

const DEFAULT_LABEL: Readonly<Record<PrStateKind, string>> = {
  ready: "Ready to merge",
  working: "Working",
  waiting: "Waiting",
  blocked: "Blocked",
};

const DAY_MS = 86_400_000;

const QueueRow = z.object({
  repo: z.string(),
  heldBy: z.string().nullable(),
  heldAt: z.string().nullable(),
  heldWhy: z.string().nullable(),
  mergeMethod: MergeMethod,
  afterMerge: z.string().nullable(),
  afterMergeIn: z.string().nullable(),
  mainChecks: PrChecks,
  mainSha: z.string().nullable(),
  lastMerged: z.string().nullable(),
  lastMergedAt: z.string().nullable(),
  runPr: z.string().nullable(),
  runAt: z.string().nullable(),
  runExitCode: z.number().int().nullable(),
  runOutput: z.string().nullable(),
  followedMerge: z.string().nullable(),
  checkWanted: z.string().nullable(),
  checkedAt: z.string().nullable(),
  factsFrom: z.enum(["git", "github"]).nullable(),
});
type QueueRow = z.infer<typeof QueueRow>;

const Argv = z.array(z.string());
const OverlapRow = z.object({ a: z.string(), b: z.string(), files: z.string() });
const ToRow = z.object({ toRef: z.string() });

function queueRow(ctx: Ctx, repo: string): QueueRow {
  return (
    one(ctx, QueueRow, "SELECT * FROM merge_queues WHERE repo = ?", [repo]) ?? {
      repo,
      heldBy: null,
      heldAt: null,
      heldWhy: null,
      mergeMethod: "squash",
      afterMerge: null,
      afterMergeIn: null,
      mainChecks: "none",
      mainSha: null,
      lastMerged: null,
      lastMergedAt: null,
      runPr: null,
      runAt: null,
      runExitCode: null,
      runOutput: null,
      followedMerge: null,
      checkWanted: null,
      checkedAt: null,
      factsFrom: null,
    }
  );
}

function ensureQueueRow(ctx: Ctx, repo: string): void {
  ctx.sql.run("INSERT OR IGNORE INTO merge_queues (repo, updatedAt) VALUES (?, ?)", [repo, ctx.now]);
}

/**
 * Asks the server for a fresh conflict check of a repo's open pull requests: something they are checked against moved.
 * The ask is a token, not a time, so a check started before it can never answer it.
 */
function wantCheck(ctx: Ctx, repo: string): void {
  ensureQueueRow(ctx, repo);
  ctx.sql.run("UPDATE merge_queues SET checkWanted = ? WHERE repo = ?", [
    String(nextNumber(ctx, "queue_check")),
    repo,
  ]);
}

/** Conflicts are found in git where a checkout is recorded and its last check could run, else from GitHub's flag. */
function conflictsFrom(project: Project, row: QueueRow): "git" | "github" {
  return project.checkout === null ? "github" : (row.factsFrom ?? "git");
}

/** The same order as the queue itself: by rank, then when queued, then by number. */
function compareEntries(a: PullRequest, b: PullRequest): number {
  const rank = (a.queueRank ?? 0) - (b.queueRank ?? 0);
  if (rank !== 0) return rank;
  const queued = (a.queuedAt ?? "").localeCompare(b.queuedAt ?? "");
  return queued !== 0 ? queued : a.number - b.number;
}

const ToldRow = z.object({ ts: z.string(), to: z.string() });

/**
 * The last time a pull request's agent was told something of this kind, and who heard it; for a refusal, only of the
 * reason GitHub gives now.
 */
function toldOf(ctx: Ctx, ref: string, about: TellAbout, reason: string | null = null): Told | null {
  const row = one(
    ctx,
    ToldRow,
    `SELECT ts, json_extract(attrs, '$.to') AS "to" FROM events
      WHERE type = 'queue.told' AND ref = ? AND json_extract(attrs, '$.about') = ?
        AND (? IS NULL OR json_extract(attrs, '$.reason') = ?)
      ORDER BY seq DESC LIMIT 1`,
    [ref, about, reason, reason],
  );
  if (row === null) return null;
  return row.to.startsWith("line:")
    ? { to: null, line: row.to.slice("line:".length), at: row.ts }
    : { to: row.to, line: null, at: row.ts };
}

/** A pull request by its ref, PR-12, or as agents have it to hand, owner/repo#12. */
export function requirePrRef(ctx: Ctx, ref: string): PullRequest {
  const byNumber = parseRepoPrRef(ref);
  const pr =
    byNumber === null ? getPr(ctx, normalizeRef(ref)) : getPrByNumber(ctx, byNumber.repo, byNumber.number);
  if (pr === null) throw notFound(ref);
  return pr;
}

/** A repo by its key here, OCT, or by its GitHub owner/name. */
function requireRepo(ctx: Ctx, raw: string): Project {
  const byKey = getProject(ctx, normalizeRef(raw)) ?? getProject(ctx, raw);
  if (byKey !== null) return byKey;
  const [byGithub] = rows(
    ctx,
    ProjectRow,
    "SELECT * FROM projects WHERE lower(repo) = lower(?) ORDER BY ref",
    [raw],
  );
  if (byGithub === undefined) throw notFound(raw);
  return byGithub;
}

function repoOf(ctx: Ctx, pr: PullRequest): Project {
  const project = pr.project === null ? null : getProject(ctx, pr.project);
  if (project === null) {
    throw new OctoError(
      "conflict",
      `${pr.ref} is in ${pr.repo}, which no repo here names, so it has no merge queue`,
      "Add the repo first: octo repo add.",
    );
  }
  return project;
}

function label(pr: PullRequest): string {
  return `${pr.ref} (${pr.repo}#${pr.number})`;
}

function isOpen(pr: PullRequest): boolean {
  return pr.state === "open" || pr.state === "draft";
}

/** The queue in order: open pull requests only, since one that merged or closed has left it. */
function entriesOf(ctx: Ctx, repo: string): PullRequest[] {
  return rows(
    ctx,
    PrRow,
    `SELECT * FROM prs WHERE project = ? AND queuedAt IS NOT NULL AND state IN ('open', 'draft')
     ORDER BY queueRank, queuedAt, number`,
    [repo],
  );
}

function linkedIssues(ctx: Ctx, pr: PullRequest): Issue[] {
  return rows(ctx, ToRow, "SELECT toRef FROM links WHERE fromRef = ? AND rel = 'implements' ORDER BY toRef", [
    pr.ref,
  ]).flatMap((row) => {
    const issue = getIssue(ctx, row.toRef);
    return issue === null ? [] : [issue];
  });
}

/** The line a pull request belongs to, and the issue on it that it implements. */
function placeOnLine(ctx: Ctx, pr: PullRequest): { line: string; issue: string } | null {
  const issue = linkedIssues(ctx, pr).find((each) => each.line !== null);
  return issue?.line === undefined || issue.line === null ? null : { line: issue.line, issue: issue.ref };
}

/**
 * Who hears what happens to a pull request (D20, flow 8): the agent that queued it; if none did, whoever holds the
 * issue it implements, then its line's owner. Null when nobody does, and it waits on the line as open work.
 */
function hearer(ctx: Ctx, pr: PullRequest): string | null {
  if (pr.queuedBy !== null) return pr.queuedBy;
  const on = placeOnLine(ctx, pr);
  if (on === null) return null;
  const holder = getIssue(ctx, on.issue)?.assignee ?? null;
  if (holder !== null && claimOn(ctx, holder, on.line) !== null) return holder;
  return claimsOn(ctx, on.line).find((claim) => claim.role === "owner")?.agent ?? null;
}

/**
 * Tells a pull request's agent something new about it, waking it if it can be woken. One it queued hears it directly;
 * otherwise it goes through the line's inbox, which finds the issue's holder or the line's owner when it is read, and
 * counts as open work on the line while nobody owns it. Whoever caused it is not told what it just did.
 */
type TellAbout = "refusal" | "main_failing" | "other";

function tell(
  ctx: Ctx,
  pr: PullRequest,
  body: string,
  about: { kind: TellAbout; reason?: string } = { kind: "other" },
  /** The caller hears it in the reply to what it just did, which counts as telling it. */
  inReply = false,
): void {
  const on = placeOnLine(ctx, pr);
  const to = hearer(ctx, pr);
  const attrs = { about: about.kind, ...(about.reason === undefined ? {} : { reason: about.reason }) };
  if (to !== null && to === ctx.actor) {
    if (!inReply) return;
    emit(ctx, {
      type: "queue.told",
      kind: "pr",
      ref: pr.ref,
      project: pr.project,
      line: on?.line ?? null,
      summary: `Told ${to} in its reply: ${body}`,
      attrs: { to, ...attrs },
    });
    return;
  }
  if (pr.queuedBy !== null) addNotice(ctx, pr.queuedBy, "queue", on?.line ?? null, body, true);
  else if (on !== null) addToInbox(ctx, on.line, "queue", pr.ref, on.issue, body);
  else return;
  emit(ctx, {
    type: "queue.told",
    kind: "pr",
    ref: pr.ref,
    project: pr.project,
    line: on?.line ?? null,
    summary: `Told ${to ?? `whoever takes ${on?.line ?? "its line"}`}: ${body}`,
    attrs: { to: to ?? `line:${on?.line ?? ""}`, ...attrs },
  });
}

/** GitHub's refusal of an entry marked ready, in the words its agent hears. */
function refusalWords(pr: PullRequest, reason: string): string {
  return `GitHub won't merge ${label(pr)}, which is marked ready: ${reason}.`;
}

/** Tells a pull request's agent GitHub flags a conflict, when no git check can name the files. */
function tellGithubConflict(ctx: Ctx, pr: PullRequest, why: string): void {
  emit(ctx, {
    type: "queue.conflicts",
    kind: "pr",
    ref: pr.ref,
    project: pr.project,
    line: placeOnLine(ctx, pr)?.line ?? null,
    summary: `${label(pr)} conflicts with main, GitHub says`,
  });
  tell(ctx, pr, `${label(pr)} conflicts with main, GitHub says; ${why}`);
}

function pushedSince(pr: PullRequest): boolean {
  return pr.stateSha !== null && pr.stateSha !== "" && pr.headSha !== "" && pr.headSha !== pr.stateSha;
}

function overlapsOf(ctx: Ctx, ref: string, among: ReadonlySet<string> | null): QueueOverlap[] {
  return rows(ctx, OverlapRow, "SELECT * FROM pr_overlaps WHERE a = ? OR b = ? ORDER BY a, b", [
    ref,
    ref,
  ]).flatMap((row) => {
    const other = row.a === ref ? row.b : row.a;
    if (among !== null && !among.has(other)) return [];
    return [{ with: other, files: Argv.parse(JSON.parse(row.files)) }];
  });
}

/** Each queued pull request's place in its repo's queue. */
export function placesOf(ctx: Ctx, prs: readonly PullRequest[]): Record<string, QueuedAt> {
  const places: Record<string, QueuedAt> = {};
  const queues = new Map<string, PullRequest[]>();
  for (const pr of prs) {
    if (pr.queuedAt === null || pr.project === null || !isOpen(pr)) continue;
    const entries = queues.get(pr.project) ?? entriesOf(ctx, pr.project);
    queues.set(pr.project, entries);
    const index = entries.findIndex((entry) => entry.ref === pr.ref);
    if (index >= 0) places[pr.ref] = { repo: pr.project, place: index + 1, of: entries.length };
  }
  return places;
}

function placeOf(ctx: Ctx, ref: string): QueuePlace {
  const pr = getPr(ctx, ref);
  if (pr === null) throw notFound(ref);
  const entries = pr.project === null ? [] : entriesOf(ctx, pr.project);
  const index = entries.findIndex((entry) => entry.ref === pr.ref);
  const queued = new Set(entries.map((entry) => entry.ref));
  return {
    pr,
    queue: pr.project,
    place: index < 0 ? null : index + 1,
    of: entries.length,
    ahead: (index < 0 ? [] : entries.slice(0, index)).map((entry) => ({
      ref: entry.ref,
      number: entry.number,
      title: entry.title,
      stateLabel: entry.stateLabel,
      line: placeOnLine(ctx, entry)?.line ?? null,
      agent: hearer(ctx, entry),
    })),
    overlaps: overlapsOf(ctx, pr.ref, queued),
  };
}

function buildEntry(ctx: Ctx, pr: PullRequest, place: number, queued: ReadonlySet<string>): QueueEntry {
  return {
    pr,
    place,
    line: placeOnLine(ctx, pr)?.line ?? null,
    agent: hearer(ctx, pr),
    issues: linkedIssues(ctx, pr).map((issue) => issue.ref),
    overlaps: overlapsOf(ctx, pr.ref, queued),
    github: githubVerdict(pr),
    pushedSince: pushedSince(pr),
    refusalTold: refusalTold(ctx, pr),
  };
}

function refusalTold(ctx: Ctx, pr: PullRequest): Told | null {
  const verdict = githubVerdict(pr);
  return verdict.merges === "no" ? toldOf(ctx, pr.ref, "refusal", verdict.reason) : null;
}

export function buildRepoQueue(ctx: Ctx, project: Project): RepoQueue {
  const row = queueRow(ctx, project.ref);
  const entries = entriesOf(ctx, project.ref);
  const queued = new Set(entries.map((entry) => entry.ref));
  const built = entries.map((pr, index) => buildEntry(ctx, pr, index + 1, queued));
  const since = new Date(Date.parse(ctx.now) - DAY_MS).toISOString();
  const afterMerge =
    row.afterMerge === null || row.afterMergeIn === null
      ? null
      : { argv: Argv.parse(JSON.parse(row.afterMerge)), in: row.afterMergeIn };
  return {
    repo: project.ref,
    name: project.name,
    github: project.repo,
    conflictsFrom: conflictsFrom(project, row),
    held:
      row.heldBy === null || row.heldAt === null
        ? null
        : { by: row.heldBy, at: row.heldAt, why: row.heldWhy ?? "" },
    settings: { mergeMethod: row.mergeMethod, afterMerge },
    main: {
      checks: row.mainChecks,
      sha: row.mainSha,
      lastMerged: row.lastMerged,
      lastMergedAt: row.lastMergedAt,
      failingTold:
        row.mainChecks === "failing" && row.lastMerged !== null
          ? toldOf(ctx, row.lastMerged, "main_failing")
          : null,
    },
    owed: {
      followUp: row.lastMerged !== null && row.lastMerged !== row.followedMerge ? row.lastMerged : null,
      check: row.checkWanted,
    },
    afterMergeRun:
      row.runAt === null || row.runExitCode === null
        ? null
        : { pr: row.runPr, at: row.runAt, exitCode: row.runExitCode, output: row.runOutput ?? "" },
    entries: built,
    open: rows(
      ctx,
      PrRow,
      "SELECT * FROM prs WHERE project = ? AND queuedAt IS NULL AND state IN ('open', 'draft') ORDER BY number",
      [project.ref],
    ),
    mergedToday: rows(
      ctx,
      PrRow,
      "SELECT * FROM prs WHERE project = ? AND state = 'merged' AND COALESCE(mergedAt, updatedAt) >= ? ORDER BY COALESCE(mergedAt, updatedAt) DESC",
      [project.ref, since],
    ),
    willMerge: built.filter((entry) => entry.pr.stateKind === "ready" && entry.github.merges === "yes")
      .length,
  };
}

/** Tells every entry whose place changed where it stands now, and why. */
function tellNewPlaces(ctx: Ctx, repo: string, before: readonly string[], why: string): void {
  const after = entriesOf(ctx, repo);
  after.forEach((entry, index) => {
    if (before.indexOf(entry.ref) === index) return;
    tell(
      ctx,
      entry,
      `${why}; ${entry.ref} is now ${ordinal(index + 1)} of ${after.length} in ${repo}'s queue.`,
    );
  });
}

function addToQueue(ctx: Ctx, pr: PullRequest, why: string): void {
  const project = repoOf(ctx, pr);
  if (!isOpen(pr)) {
    throw new OctoError("conflict", `${label(pr)} is ${pr.state}, so it cannot be queued`);
  }
  if (pr.queuedAt !== null) return;
  const entries = entriesOf(ctx, project.ref);
  const last = entries.at(-1)?.queueRank ?? 0;
  const changes = applyPatch(ctx, "prs", pr.ref, pr, {
    queuedAt: ctx.now,
    queuedBy: ctx.developer || ctx.system ? null : ctx.actor,
    queueRank: last + 1,
  });
  emit(ctx, {
    type: "queue.added",
    kind: "pr",
    ref: pr.ref,
    project: project.ref,
    line: placeOnLine(ctx, pr)?.line ?? null,
    summary: `${label(pr)} joined ${project.ref}'s queue, ${ordinal(entries.length + 1)} of ${entries.length + 1}${why === "" ? "" : `: ${why}`}`,
    changes,
  });
  // A new entry is checked against main and the rest of the queue straight away, for its conflicts and overlaps.
  wantCheck(ctx, project.ref);
}

/**
 * Leaves the queue: taken out, merged or closed. Its agent hears why, and every entry behind it its new place.
 */
function leaveQueue(ctx: Ctx, pr: PullRequest, toItsAgent: string, toOthers: string): void {
  if (pr.queuedAt === null || pr.project === null) return;
  // A merge or a close is already recorded, so the queue as it was is rebuilt with this entry back in its place.
  const before = [...entriesOf(ctx, pr.project).filter((entry) => entry.ref !== pr.ref), pr]
    .sort(compareEntries)
    .map((entry) => entry.ref);
  tell(ctx, pr, toItsAgent);
  ctx.sql.run("UPDATE prs SET queuedAt = NULL, queueRank = NULL WHERE ref = ?", [pr.ref]);
  ctx.sql.run("DELETE FROM pr_overlaps WHERE a = ? OR b = ?", [pr.ref, pr.ref]);
  tellNewPlaces(ctx, pr.project, before, toOthers);
}

/**
 * Sets the state its agent says it is in. Said again with the same kind, it keeps when it took that kind; with the same
 * words and no new detail, it keeps its detail. Ready queues it.
 */
function setState(
  ctx: Ctx,
  pr: PullRequest,
  kind: PrStateKind | null,
  given: string | undefined,
  detail: string | undefined,
): QueuePlace {
  const words =
    given === undefined || given.trim() === "" ? (kind === null ? null : DEFAULT_LABEL[kind]) : given.trim();
  const sameKind = kind !== null && pr.stateKind === kind;
  const sameWords = sameKind && pr.stateLabel === words;
  const said = detail?.trim() ?? "";
  const changes = applyPatch(
    ctx,
    "prs",
    pr.ref,
    pr,
    kind === null
      ? { stateKind: null, stateLabel: null, stateDetail: null, stateBy: null, stateAt: null, stateSha: null }
      : {
          stateKind: kind,
          stateLabel: words,
          stateDetail: said === "" ? (sameWords ? undefined : null) : said,
          stateBy: ctx.actor,
          stateAt: sameKind ? undefined : ctx.now,
          stateSha: pr.headSha,
        },
  );
  const updated = getPr(ctx, pr.ref) ?? pr;
  if (Object.keys(changes).length > 0) {
    const was = pr.stateKind;
    emit(ctx, {
      type:
        kind === "ready"
          ? "pr.ready_to_merge"
          : kind === null && was === "ready"
            ? "pr.not_ready_to_merge"
            : "pr.state_set",
      kind: "pr",
      ref: pr.ref,
      project: pr.project,
      line: placeOnLine(ctx, pr)?.line ?? null,
      summary:
        kind === null
          ? `${label(pr)} has no state now: ${pr.title}`
          : `${label(pr)} is ${kind}: ${words ?? ""}${said === "" ? "" : `. ${said}`}`,
      attrs: { kind: kind ?? "none" },
      changes,
    });
  }
  if (kind === "ready" && updated.queuedAt === null && isOpen(updated) && updated.project !== null) {
    addToQueue(ctx, updated, said);
  }
  // Said ready while GitHub refuses it: whoever said it hears why in the reply, and the entry's agent, if another, now.
  const verdict = githubVerdict(updated);
  if (kind === "ready" && pr.stateKind !== "ready" && verdict.merges === "no" && isOpen(updated)) {
    const queued = getPr(ctx, pr.ref) ?? updated;
    tell(
      ctx,
      queued,
      refusalWords(queued, verdict.reason ?? ""),
      { kind: "refusal", reason: verdict.reason ?? "" },
      true,
    );
  }
  return placeOf(ctx, pr.ref);
}

/**
 * What a sync from GitHub means for the queue: a merge or a close takes the entry out and moves the rest up; GitHub
 * refusing an entry marked ready, or flagging a conflict where no checkout gives the files, is told to its agent.
 * Returns whether it merged just now.
 */
export function afterSync(ctx: Ctx, before: PullRequest, after: PullRequest): boolean {
  if (isOpen(before) && after.state === "merged" && after.project !== null) {
    ensureQueueRow(ctx, after.project);
    // Main moved: the rest are checked against it.
    wantCheck(ctx, after.project);
    ctx.sql.run("UPDATE merge_queues SET lastMerged = ?, lastMergedAt = ?, updatedAt = ? WHERE repo = ?", [
      after.ref,
      after.mergedAt ?? ctx.now,
      ctx.now,
      after.project,
    ]);
    const commit = after.mergeSha === null ? "" : ` as ${after.mergeSha.slice(0, 7)}`;
    leaveQueue(
      ctx,
      after,
      `${label(after)} merged into ${after.baseRef === "" ? "main" : after.baseRef}${commit} and left ${after.project}'s queue.`,
      `${after.ref} merged`,
    );
    return true;
  }
  if (isOpen(before) && after.state === "closed") {
    leaveQueue(
      ctx,
      after,
      `${label(after)} was closed without merging and left ${after.project ?? ""}'s queue.`,
      `${after.ref} was closed`,
    );
    return false;
  }
  if (!isOpen(after)) return false;
  // A push moves what the conflict check looks at.
  if (after.project !== null && after.headSha !== "" && after.headSha !== before.headSha) {
    wantCheck(ctx, after.project);
  }
  const was = githubVerdict(before);
  const now = githubVerdict(after);
  if (
    after.stateKind === "ready" &&
    now.merges === "no" &&
    (was.merges !== "no" || was.reason !== now.reason)
  ) {
    emit(ctx, {
      type: "queue.github_refuses",
      kind: "pr",
      ref: after.ref,
      project: after.project,
      line: placeOnLine(ctx, after)?.line ?? null,
      summary: `GitHub won't merge ${label(after)}: ${now.reason ?? ""}`,
    });
    tell(ctx, after, refusalWords(after, now.reason ?? ""), { kind: "refusal", reason: now.reason ?? "" });
  }
  if (after.queuedAt !== null && before.checks !== "failing" && after.checks === "failing") {
    tell(ctx, after, `${label(after)}'s checks fail at ${after.headSha.slice(0, 7)}.`);
  }
  const project = after.project === null ? null : getProject(ctx, after.project);
  if (
    project !== null &&
    conflictsFrom(project, queueRow(ctx, project.ref)) === "github" &&
    before.mergeable !== "conflicting" &&
    after.mergeable === "conflicting"
  ) {
    tellGithubConflict(ctx, after, cannotName(project));
  }
  return false;
}

/** Why the files of a conflict GitHub flags cannot be named. */
function cannotName(project: Project): string {
  return project.checkout === null
    ? `with no checkout of ${project.ref} recorded here, it cannot name the files.`
    : `git could not check ${project.ref}'s checkout here, so it cannot name the files.`;
}

function sortedUnique(files: readonly string[]): string[] {
  return [...new Set(files)].sort();
}

function sameFiles(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((file, index) => file === b[index]);
}

function queueEvent(
  ctx: Ctx,
  project: Project,
  type: "queue.held" | "queue.resumed" | "queue.set" | "queue.main_checks" | "queue.after_merge",
  summary: string,
): void {
  emit(ctx, { type, kind: "project", ref: project.ref, project: project.ref, summary });
}

/** Where a move puts an entry: a rank between its new neighbours. */
function rankFor(
  entries: readonly PullRequest[],
  moving: PullRequest,
  where: { before?: string; after?: string; first?: boolean; last?: boolean },
  ctx: Ctx,
): number {
  const others = entries.filter((entry) => entry.ref !== moving.ref);
  const rank = (pr: PullRequest | undefined) => pr?.queueRank ?? 0;
  if (where.first === true) return others.length === 0 ? 1 : rank(others[0]) - 1;
  if (where.last === true) return others.length === 0 ? 1 : rank(others.at(-1)) + 1;
  const anchorRef = where.before ?? where.after ?? "";
  const anchor = requirePrRef(ctx, anchorRef);
  const index = others.findIndex((entry) => entry.ref === anchor.ref);
  if (anchor.ref === moving.ref)
    throw new OctoError("conflict", `${moving.ref} cannot move relative to itself`);
  if (index < 0) {
    throw new OctoError(
      "conflict",
      `${anchor.ref} is not in ${moving.project ?? ""}'s queue`,
      "See it: octo queue.",
    );
  }
  if (where.before !== undefined) {
    const previous = others[index - 1];
    return previous === undefined ? rank(others[index]) - 1 : (rank(previous) + rank(others[index])) / 2;
  }
  const next = others[index + 1];
  return next === undefined ? rank(others[index]) + 1 : (rank(others[index]) + rank(next)) / 2;
}

function describeWhere(where: { before?: string; after?: string; first?: boolean; last?: boolean }): string {
  if (where.first === true) return "to the front";
  if (where.last === true) return "to the back";
  if (where.before !== undefined) return `before ${where.before}`;
  return `after ${where.after ?? ""}`;
}

/** Replaces a repo's overlaps between queued entries; both agents of a pair new or changed are told. */
function recordOverlaps(
  ctx: Ctx,
  project: Project,
  overlaps: readonly { a: string; b: string; files: readonly string[] }[],
): void {
  const pairs = new Map<string, { a: string; b: string; files: string[] }>();
  for (const overlap of overlaps) {
    const a = requirePrRef(ctx, overlap.a).ref;
    const b = requirePrRef(ctx, overlap.b).ref;
    if (a === b) continue;
    const [first, second] = a < b ? [a, b] : [b, a];
    pairs.set(`${first} ${second}`, { a: first, b: second, files: sortedUnique(overlap.files) });
  }
  const known = new Map<string, string[]>(
    rows(ctx, OverlapRow, "SELECT o.* FROM pr_overlaps o JOIN prs p ON p.ref = o.a WHERE p.project = ?", [
      project.ref,
    ]).map((row) => [`${row.a} ${row.b}`, Argv.parse(JSON.parse(row.files))]),
  );
  ctx.sql.run("DELETE FROM pr_overlaps WHERE a IN (SELECT ref FROM prs WHERE project = ?)", [project.ref]);
  const order = entriesOf(ctx, project.ref).map((entry) => entry.ref);
  for (const [key, pair] of pairs) {
    ctx.sql.run("INSERT INTO pr_overlaps (a, b, files, foundAt) VALUES (?, ?, ?, ?)", [
      pair.a,
      pair.b,
      JSON.stringify(pair.files),
      ctx.now,
    ]);
    const before = known.get(key);
    if (before !== undefined && sameFiles(before, pair.files)) continue;
    const ahead = order.indexOf(pair.a) <= order.indexOf(pair.b) ? pair.a : pair.b;
    const behind = ahead === pair.a ? pair.b : pair.a;
    const body = `${pair.a} and ${pair.b} will conflict in ${pair.files.join(", ")}. ${ahead} is ahead of ${behind}; settle the order between you, and to swap them: octo queue move ${ahead} --after ${behind} "<why>".`;
    emit(ctx, {
      type: "queue.overlaps",
      kind: "pr",
      ref: pair.a,
      project: project.ref,
      summary: `${pair.a} and ${pair.b} will conflict in ${pair.files.join(", ")}`,
      related: [pair.b],
    });
    for (const ref of [pair.a, pair.b]) {
      const pr = getPr(ctx, ref);
      if (pr !== null) tell(ctx, pr, body);
    }
  }
}

/**
 * One pull request's facts from a git check: its conflict files and how far behind main it is. Its agent hears what
 * changed, in one message: new or settled conflicts, and falling further behind (catching up is its own doing).
 */
function gitFacts(
  ctx: Ctx,
  project: Project,
  item: { ref: string; conflicts: readonly string[]; behindBy: number | null },
  sinceRef: string | null,
  since: string,
): void {
  const pr = requirePrRef(ctx, item.ref);
  if (pr.project !== project.ref) return;
  const files = sortedUnique(item.conflicts);
  const was = pr.conflictFiles;
  applyPatch(ctx, "prs", pr.ref, pr, {
    conflictFiles: files,
    conflictSince: files.length === 0 ? null : sameFiles(was, files) ? undefined : sinceRef,
    behindBy: item.behindBy,
  });
  if (!isOpen(pr)) return;
  const said: string[] = [];
  if (!sameFiles(was, files)) {
    const body =
      files.length === 0
        ? `${label(pr)} no longer conflicts with main.`
        : `${label(pr)} conflicts with main${since}: ${files.join(", ")}.`;
    emit(ctx, {
      type: "queue.conflicts",
      kind: "pr",
      ref: pr.ref,
      project: project.ref,
      line: placeOnLine(ctx, pr)?.line ?? null,
      summary: body,
      attrs: { files },
    });
    said.push(body);
  }
  const behind = item.behindBy ?? 0;
  if (pr.queuedAt !== null && behind > (pr.behindBy ?? 0)) {
    said.push(`${label(pr)} is ${behind} commit${behind === 1 ? "" : "s"} behind main${since}.`);
  }
  if (said.length > 0) tell(ctx, getPr(ctx, pr.ref) ?? pr, said.join(" "));
}

/**
 * git could not check the repo's checkout, or there is none: what it found before no longer stands, so it goes without
 * telling anyone a conflict went away, and GitHub's flag speaks instead. Moving off git, the pull requests GitHub flags
 * now are told, since nobody heard of them from git.
 */
function githubFacts(ctx: Ctx, project: Project, was: "git" | "github"): void {
  const open = rows(ctx, PrRow, "SELECT * FROM prs WHERE project = ? AND state IN ('open', 'draft')", [
    project.ref,
  ]);
  for (const pr of open) {
    applyPatch(ctx, "prs", pr.ref, pr, { conflictFiles: [], conflictSince: null, behindBy: null });
  }
  ctx.sql.run("DELETE FROM pr_overlaps WHERE a IN (SELECT ref FROM prs WHERE project = ?)", [project.ref]);
  if (was === "github") return;
  for (const pr of open) {
    if (pr.mergeable === "conflicting")
      tellGithubConflict(ctx, getPr(ctx, pr.ref) ?? pr, cannotName(project));
  }
}

export const queueOps = [
  bind(contracts.prReadyToMerge, (ctx, input) => {
    const pr = requirePrRef(ctx, input.ref);
    if (input.ready === false) return setState(ctx, pr, null, undefined, undefined);
    return setState(ctx, pr, "ready", undefined, input.why);
  }),

  bind(contracts.prState, (ctx, input) =>
    setState(ctx, requirePrRef(ctx, input.ref), input.kind, input.label, input.detail),
  ),

  bind(contracts.queueAdd, (ctx, input) => {
    const pr = requirePrRef(ctx, input.ref);
    addToQueue(ctx, pr, input.why?.trim() ?? "");
    return placeOf(ctx, pr.ref);
  }),

  bind(contracts.queueOut, (ctx, input) => {
    const pr = requirePrRef(ctx, input.ref);
    if (pr.queuedAt === null || pr.project === null) return placeOf(ctx, pr.ref);
    const why = input.why?.trim() ?? "";
    const reason = why === "" ? "" : `: ${why}`;
    emit(ctx, {
      type: "queue.removed",
      kind: "pr",
      ref: pr.ref,
      project: pr.project,
      line: placeOnLine(ctx, pr)?.line ?? null,
      summary: `${label(pr)} was taken out of ${pr.project}'s queue by ${ctx.actor}${reason}`,
    });
    leaveQueue(
      ctx,
      pr,
      `${label(pr)} was taken out of ${pr.project}'s queue by ${ctx.actor}${reason}. Put it back with octo queue add ${pr.ref}.`,
      `${pr.ref} was taken out by ${ctx.actor}${reason}`,
    );
    return placeOf(ctx, pr.ref);
  }),

  bind(contracts.queueMove, (ctx, input) => {
    const pr = requirePrRef(ctx, input.ref);
    if (pr.queuedAt === null || pr.project === null || !isOpen(pr)) {
      throw new OctoError(
        "conflict",
        `${label(pr)} is not queued`,
        `Queue it first: octo queue add ${pr.ref}.`,
      );
    }
    const entries = entriesOf(ctx, pr.project);
    const before = entries.map((entry) => entry.ref);
    const rank = rankFor(entries, pr, input, ctx);
    applyPatch(ctx, "prs", pr.ref, pr, { queueRank: rank });
    const why = input.why.trim();
    const where = describeWhere(input);
    emit(ctx, {
      type: "queue.moved",
      kind: "pr",
      ref: pr.ref,
      project: pr.project,
      line: placeOnLine(ctx, pr)?.line ?? null,
      summary: `${label(pr)} moved ${where} in ${pr.project}'s queue by ${ctx.actor}: ${why}`,
    });
    tellNewPlaces(ctx, pr.project, before, `${pr.ref} moved ${where} by ${ctx.actor}: ${why}`);
    return placeOf(ctx, pr.ref);
  }),

  bind(contracts.queueHold, (ctx, input) => {
    const project = requireRepo(ctx, input.repo);
    ensureQueueRow(ctx, project.ref);
    ctx.sql.run("UPDATE merge_queues SET heldBy = ?, heldAt = ?, heldWhy = ?, updatedAt = ? WHERE repo = ?", [
      ctx.actor,
      ctx.now,
      input.why,
      ctx.now,
      project.ref,
    ]);
    queueEvent(ctx, project, "queue.held", `${project.ref}'s queue is held by ${ctx.actor}: ${input.why}`);
    return buildRepoQueue(ctx, project);
  }),

  bind(contracts.queueResume, (ctx, input) => {
    const project = requireRepo(ctx, input.repo);
    if (queueRow(ctx, project.ref).heldBy === null) return buildRepoQueue(ctx, project);
    ctx.sql.run(
      "UPDATE merge_queues SET heldBy = NULL, heldAt = NULL, heldWhy = NULL, updatedAt = ? WHERE repo = ?",
      [ctx.now, project.ref],
    );
    const why = input.why?.trim() ?? "";
    queueEvent(
      ctx,
      project,
      "queue.resumed",
      `${project.ref}'s queue was resumed by ${ctx.actor}${why === "" ? "" : `: ${why}`}`,
    );
    return buildRepoQueue(ctx, project);
  }),

  bind(contracts.queueSet, (ctx, input) => {
    const project = requireRepo(ctx, input.repo);
    ensureQueueRow(ctx, project.ref);
    const said: string[] = [];
    if (input.mergeMethod !== undefined) {
      ctx.sql.run("UPDATE merge_queues SET mergeMethod = ?, updatedAt = ? WHERE repo = ?", [
        input.mergeMethod,
        ctx.now,
        project.ref,
      ]);
      said.push(`merge method ${input.mergeMethod}`);
    }
    if (input.afterMerge !== undefined) {
      const command = input.afterMerge;
      ctx.sql.run("UPDATE merge_queues SET afterMerge = ?, afterMergeIn = ?, updatedAt = ? WHERE repo = ?", [
        command === null ? null : JSON.stringify(command.argv),
        command === null ? null : command.in,
        ctx.now,
        project.ref,
      ]);
      said.push(
        command === null
          ? "no after-merge command"
          : `after merge, ${command.argv.join(" ")} in ${command.in}`,
      );
    }
    if (said.length > 0) {
      queueEvent(ctx, project, "queue.set", `${ctx.actor} set ${project.ref}'s queue: ${said.join("; ")}`);
    }
    return buildRepoQueue(ctx, project);
  }),

  bind(contracts.queueShow, (ctx, input) => {
    if (input.repo !== undefined) return [buildRepoQueue(ctx, requireRepo(ctx, input.repo))];
    return rows(ctx, ProjectRow, "SELECT * FROM projects WHERE repo IS NOT NULL ORDER BY ref").map(
      (project) => buildRepoQueue(ctx, project),
    );
  }),

  bind(contracts.queueFacts, (ctx, input) => {
    requireServer(ctx);
    const project = requireRepo(ctx, input.repo);
    ensureQueueRow(ctx, project.ref);
    const row = queueRow(ctx, project.ref);
    // What these facts settle of what the server owed: the follow-up of the merge they come from, and the check asked.
    if (input.since !== null) {
      ctx.sql.run("UPDATE merge_queues SET followedMerge = ? WHERE repo = ?", [input.since, project.ref]);
    }
    if (input.checked !== undefined && input.checked !== null && input.checked === row.checkWanted) {
      ctx.sql.run("UPDATE merge_queues SET checkWanted = NULL WHERE repo = ?", [project.ref]);
    }
    const checking = input.main === undefined || input.prs.length > 0 || input.overlaps !== undefined;
    if (checking) {
      ctx.sql.run("UPDATE merge_queues SET factsFrom = ?, checkedAt = ? WHERE repo = ?", [
        input.source,
        ctx.now,
        project.ref,
      ]);
    }
    if (checking && input.source === "github") {
      githubFacts(ctx, project, conflictsFrom(project, row));
    } else {
      const since = input.since === null ? "" : ` since ${input.since} merged`;
      for (const item of input.prs) gitFacts(ctx, project, item, input.since, since);
      if (input.overlaps !== undefined) recordOverlaps(ctx, project, input.overlaps);
    }

    if (input.main !== undefined) {
      ctx.sql.run("UPDATE merge_queues SET mainChecks = ?, mainSha = ?, updatedAt = ? WHERE repo = ?", [
        input.main.checks,
        input.main.sha,
        ctx.now,
        project.ref,
      ]);
      if (input.main.checks === "failing" && row.mainChecks !== "failing") {
        const last = row.lastMerged === null ? null : getPr(ctx, row.lastMerged);
        queueEvent(
          ctx,
          project,
          "queue.main_checks",
          `main's checks fail in ${project.ref}${last === null ? "" : ` since ${last.ref} merged`}`,
        );
        if (last !== null) {
          tell(
            ctx,
            last,
            `main's checks fail since ${label(last)} merged, which was yours. Holding ${project.ref}'s queue is your call: octo queue hold ${project.ref} "<why>".`,
            { kind: "main_failing" },
          );
        }
      } else if (input.main.checks !== row.mainChecks && row.mainChecks === "failing") {
        queueEvent(
          ctx,
          project,
          "queue.main_checks",
          `main's checks are ${input.main.checks} again in ${project.ref}`,
        );
      }
    }
    return buildRepoQueue(ctx, project);
  }),

  bind(contracts.queueAfterMerge, (ctx, input) => {
    requireServer(ctx);
    const project = requireRepo(ctx, input.repo);
    ensureQueueRow(ctx, project.ref);
    ctx.sql.run(
      "UPDATE merge_queues SET runPr = ?, runAt = ?, runExitCode = ?, runOutput = ?, updatedAt = ? WHERE repo = ?",
      [input.pr, ctx.now, input.exitCode, input.output, ctx.now, project.ref],
    );
    queueEvent(
      ctx,
      project,
      "queue.after_merge",
      input.exitCode === 0
        ? `${project.ref}'s after-merge command ran${input.pr === null ? "" : ` for ${input.pr}`}`
        : `${project.ref}'s after-merge command failed with ${input.exitCode}${input.pr === null ? "" : ` after ${input.pr}`}`,
    );
    return buildRepoQueue(ctx, project);
  }),
];
