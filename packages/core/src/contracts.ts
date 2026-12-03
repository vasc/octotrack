import { z } from "zod";
import { isIsoDate } from "./query/match.ts";
import {
  Agent,
  AgentView,
  AgentWake,
  AtView,
  Bootstrap,
  Channel,
  Decision,
  DecisionCard,
  DecisionKind,
  DecisionReportStatus,
  Drift,
  EntityDetail,
  EntitySummary,
  FeedPage,
  GithubMergeState,
  HeldItem,
  HomeView,
  Horizon,
  Idea,
  Issue,
  IssueCard,
  IssueStatus,
  Line,
  LineDetail,
  LinePlacement,
  LineStart,
  Link,
  LinkRel,
  MergeMethod,
  Milestone,
  NextWork,
  Notice,
  PendingChoice,
  Place,
  PlanBranch,
  PlanStep,
  PlanStepStatus,
  PrCard,
  PrChecks,
  Priority,
  PrMergeable,
  Project,
  ProjectCard,
  ProjectStatus,
  PrReview,
  PrState,
  PrStateKind,
  PullRequest,
  PushNote,
  PushSubscription,
  QueuePlace,
  RepoQueue,
  RunnerClose,
  RunnerDue,
  RunnerStatus,
  RunnerWorktree,
  RunningWake,
  StartCause,
  StartRole,
  StepRef,
  StatusUpdate,
  TakeResult,
  UpdateLevel,
  UrgentReason,
  View,
  WakeEnd,
  Watch,
  WatchResult,
  WatchSpec,
} from "./schemas.ts";

/** The typed shape of one operation. Importable from the browser: it holds schemas only, no server code. */
export interface Contract<I extends z.ZodType, O extends z.ZodType> {
  name: string;
  summary: string;
  mutates: boolean;
  input: I;
  output: O;
}

function read<I extends z.ZodType, O extends z.ZodType>(
  name: string,
  summary: string,
  input: I,
  output: O,
): Contract<I, O> {
  return { name, summary, mutates: false, input, output };
}

function write<I extends z.ZodType, O extends z.ZodType>(
  name: string,
  summary: string,
  input: I,
  output: O,
): Contract<I, O> {
  return { name, summary, mutates: true, input, output };
}

const Refs = z.array(z.string()).min(1);
const ListInput = z.strictObject({
  query: z.string().optional(),
  limit: z.number().int().positive().max(1000).optional(),
});
const IfVersion = z.number().int().optional();
const Empty = z.strictObject({});
/** Text a person has to read. Spaces alone do not count as saying something. */
const Text = z.string().trim().min(1);
/**
 * `adapter:address`. Kept narrow, since the address ends up as an argument to a command: it cannot start with a dash, so
 * it cannot pass for an option, and holds nothing a shell would read.
 */
const WakeAddress = z.string().regex(/^[a-z][a-z0-9_-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/);
/** A GitHub repo, owner/name: what the runner clones and works in, so nothing else is taken. */
const RepoSlug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/, {
  error: "A GitHub repo is owner/name",
});
/** A date or a timestamp. Anything unparseable could never be flagged overdue, so it is refused here. */
const DateText = z.string().refine(isIsoDate, { error: "Use a real date, YYYY-MM-DD, or an ISO timestamp" });

const OptionInput = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});

export const PrInput = z.strictObject({
  repo: z.string().min(1),
  number: z.number().int().positive(),
  title: Text,
  body: z.string().optional(),
  url: z.string().optional(),
  state: PrState,
  checks: PrChecks.optional(),
  review: PrReview.optional(),
  mergeable: PrMergeable.optional(),
  headRef: z.string().optional(),
  baseRef: z.string().optional(),
  headSha: z.string().optional(),
  author: z.string().optional(),
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  mergedAt: z.string().nullable().optional(),
  closedAt: z.string().nullable().optional(),
  /** GitHub's own word on whether it will merge it now. */
  mergeState: GithubMergeState.optional(),
  mergeSha: z.string().nullable().optional(),
  issues: z.array(z.string()).optional(),
});
export type PrInput = z.infer<typeof PrInput>;

const ResolveItem = z.strictObject({
  ref: z.string(),
  option: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  decidedAt: DateText.optional(),
  sourceUrl: z.string().optional(),
});

export const ResolveBatchResult = z.object({
  results: z.array(
    z.object({
      ref: z.string(),
      ok: z.boolean(),
      decision: Decision.nullable(),
      error: z.string().nullable(),
    }),
  ),
});

export const LinkGraph = z.object({
  root: z.string(),
  nodes: z.array(EntitySummary),
  edges: z.array(Link),
});

export const DriftAckResult = z.object({ acknowledged: z.array(Drift) });

const LineRef = z.strictObject({ ref: z.string() });

export const contracts = {
  pushSubscribe: write(
    "push.subscribe",
    "Let this browser's phone be buzzed for urgent questions and the top lines (the developer)",
    PushSubscription.strict(),
    z.object({ endpoint: z.string() }),
  ),
  pushUnsubscribe: write(
    "push.unsubscribe",
    "Stop buzzing a browser",
    z.strictObject({ endpoint: z.string() }),
    z.object({ endpoint: z.string() }),
  ),
  pushSubscriptions: read(
    "push.subscriptions",
    "Browsers to buzz. Only the server reads these",
    Empty,
    z.array(PushSubscription),
  ),
  pushSeen: write(
    "push.seen",
    "The developer opened the app: each line may buzz once more",
    Empty,
    z.object({ at: z.string() }),
  ),
  pushDue: read("push.due", "Notifications due to buzz the phone", Empty, z.array(PushNote)),
  pushSent: write(
    "push.sent",
    "Record notifications sent, so each buzzes once",
    z.strictObject({ keys: z.array(z.string()) }),
    z.object({ sent: z.number().int() }),
  ),
  runnerReport: write(
    "runner.report",
    "How the local runner is set up on this machine. The server says this when it starts",
    RunnerStatus.strict(),
    RunnerStatus,
  ),
  runnerDue: read(
    "runner.due",
    "Working lines due a session the start command runs, up to the cap: owners first, then helpers for unclaimed work",
    Empty,
    z.array(RunnerDue),
  ),
  runnerStart: write(
    "runner.start",
    "Record a session being started for a line, and give it its name",
    z.strictObject({
      line: z.string(),
      repo: z.string(),
      worktree: z.string().optional(),
      role: StartRole.optional(),
    }),
    z.object({
      name: z.string(),
      line: z.string(),
      repo: z.string(),
      /** A gone session's worktree handed on for this line, to start in instead of a new one. */
      worktree: z.string().nullable(),
      /** Octotrack made the branch octo/<name> before, for this name: a retry may take it up again, a new start never. */
      ownBranch: z.boolean(),
    }),
  ),
  runnerSpawned: write(
    "runner.spawned",
    "Record that a session's process started, which starts its check-in; says whether it should still run",
    z.strictObject({ name: z.string(), pid: z.number().int().positive() }),
    z.object({ go: z.boolean(), why: z.string().nullable() }),
  ),
  runnerLive: read(
    "runner.live",
    "Sessions Octotrack started whose process has not been seen to exit, with their process ids",
    Empty,
    z.array(
      z.object({ name: z.string(), pid: z.number().int().nullable(), spawnedAt: z.string().nullable() }),
    ),
  ),
  runnerExited: write(
    "runner.exited",
    "Record that a session Octotrack started has exited, with its code and last output, and why when the runner knows",
    z.strictObject({
      name: z.string(),
      code: z.number().int(),
      output: z.string(),
      /** What stopped it before it ran, as the runner saw it: no usable checkout of the repo. */
      cause: StartCause.optional(),
    }),
    LineStart,
  ),
  runnerRetry: write(
    "runner.retry",
    "Try now: start a session for a line again without waiting; with same, every line stopped the same way; with anyway, past the cap, once",
    z.strictObject({ line: z.string(), same: z.boolean().optional(), anyway: z.boolean().optional() }),
    z.object({ lines: z.array(z.string()) }),
  ),
  runnerDry: write(
    "runner.dry",
    "Record what the runner would have started, in watch mode",
    z.strictObject({ line: z.string(), repo: z.string(), role: StartRole.optional() }),
    z.object({ line: z.string() }),
  ),
  runnerCloses: read(
    "runner.closes",
    "Pull requests still open on lines that are done or dropped, once their wind-down is over",
    Empty,
    z.array(RunnerClose),
  ),
  runnerClosed: write(
    "runner.closed",
    "Record that a pull request was closed with its line, that closing it failed and why, or in watch mode that it would have been",
    z.strictObject({ pr: z.string(), dry: z.boolean().optional(), error: z.string().optional() }),
    z.object({ pr: z.string() }),
  ),
  runnerRestarted: write(
    "runner.restarted",
    "Settle sessions from before a server restart whose process is gone; those named alive are watched by process id",
    z.strictObject({ alive: z.array(z.string()).optional() }),
    z.object({ settled: z.number().int() }),
  ),
  runnerWorktree: write(
    "runner.worktree",
    "Record a worktree Octotrack made",
    RunnerWorktree.strict(),
    RunnerWorktree,
  ),
  runnerStops: read(
    "runner.stops",
    "Agents the developer stopped whose stop command has not run yet, and whether a wake ran for it when stopped",
    Empty,
    z.array(
      z.object({
        name: z.string(),
        /**
         * A wake the server ran for it when it was stopped: the server's wake dispatcher, which started it, ends it, so
         * the runner neither ends it nor runs the stop command for it (fifth audit, B10).
         */
        woken: z.boolean(),
      }),
    ),
  ),
  runnerStopRan: write(
    "runner.stop_ran",
    "Record what Stop did on this machine for a stopped agent: its process ended, the stop command run; or in watch mode what it would have done",
    z.strictObject({
      name: z.string(),
      /** Its exit code; negative when the runner did not run it, with why in output. */
      code: z.number().int(),
      output: z.string(),
      dry: z.boolean().optional(),
      /** The runner ended the session's process group itself: one it started. */
      ended: z.boolean().optional(),
      /** False when no stop command is set, so only the process was ended. */
      command: z.boolean().optional(),
    }),
    z.object({ name: z.string() }),
  ),
  repoCheckout: write(
    "repo.checkout",
    "Set a repo's main checkout on this machine, where new worktrees are made; with retry, then Try now on that line",
    z.strictObject({
      repo: z.string(),
      path: z.string().refine((path) => path.startsWith("/"), "An absolute path"),
      retry: z.string().optional(),
    }),
    Project,
  ),
  runnerCleanups: read(
    "runner.cleanups",
    "Worktrees Octotrack made that no session uses any more",
    Empty,
    z.array(RunnerWorktree),
  ),
  runnerRemoved: write(
    "runner.removed",
    "Record that a worktree was removed",
    z.strictObject({ path: z.string() }),
    z.object({ path: z.string() }),
  ),
  choiceMake: write(
    "choice.make",
    "Make one of the developer's choices wait a few seconds, with Undo, before it takes effect (the developer)",
    z.strictObject({
      op: z.string(),
      input: z.unknown(),
      summary: Text,
      delayMs: z.number().int().min(0).max(60_000).optional(),
      /** The draft the words were typed in: kept through Undo, deleted once the choice takes effect. */
      draft: z.string().min(1).optional(),
    }),
    PendingChoice,
  ),
  choiceUndo: write(
    "choice.undo",
    "Undo a choice still waiting",
    z.strictObject({ id: z.number().int() }),
    PendingChoice,
  ),
  choiceNow: write(
    "choice.now",
    "Apply a waiting choice at once",
    z.strictObject({ id: z.number().int() }),
    PendingChoice,
  ),
  choiceList: read(
    "choice.list",
    "Choices still waiting to take effect, and any that failed until they are dismissed",
    Empty,
    z.array(PendingChoice),
  ),
  draftSave: write(
    "draft.save",
    "Keep a half-written answer, note or outcome, so it can be finished later or elsewhere; empty clears it",
    z.strictObject({ key: z.string().min(1), text: z.string() }),
    z.object({ key: z.string(), text: z.string().nullable() }),
  ),
  draftGet: read(
    "draft.get",
    "Read a kept draft",
    z.strictObject({ key: z.string().min(1) }),
    z.object({ key: z.string(), text: z.string().nullable() }),
  ),
  lineAdd: write(
    "line.add",
    "Add a line of work where it belongs",
    z.strictObject({
      title: Text,
      doneWhen: Text,
      repos: z.array(z.string()).optional(),
      where: z.enum(["working", "up_next", "tabled"]),
      reason: Text.optional(),
      lookAgainAt: DateText.optional(),
    }),
    Line,
  ),
  linePropose: write(
    "line.propose",
    "Propose a line of work, recommending where it goes and why",
    z.strictObject({
      title: Text,
      doneWhen: Text,
      repos: z.array(z.string()).optional(),
      recommendation: LinePlacement,
      why: Text,
      place: z.enum(["start", "queue"]).optional(),
      /** Only for something broken on a line no agent may work on, such as a done service. */
      urgent: UrgentReason.optional(),
    }),
    Line,
  ),
  lineStart: write("line.start", "Start a line: it joins the bottom of working on", LineRef, Line),
  lineQueue: write("line.queue", "Move a line to up next, at the end", LineRef, Line),
  lineTable: write(
    "line.table",
    "Table a line, saying why if there is a why, with an optional date to look again",
    z.strictObject({ ref: z.string(), reason: Text.optional(), lookAgainAt: DateText.optional() }),
    Line,
  ),
  lineDone: write("line.done", "Finish a line", LineRef, Line),
  lineDrop: write("line.drop", "Drop a line", LineRef, Line),
  lineReject: write("line.reject", "Not a line: drop a proposal", LineRef, Line),
  lineFold: write(
    "line.fold",
    "Fold a line into another: its issues move there and it ends",
    z.strictObject({ ref: z.string(), into: z.string() }),
    Line,
  ),
  lineOrder: write(
    "line.order",
    "Move a line within its section: to the top or bottom, or before or after another line",
    z.strictObject({
      ref: z.string(),
      to: z.enum(["top", "bottom"]).optional(),
      before: z.string().optional(),
      after: z.string().optional(),
    }),
    Line,
  ),
  lineShow: read("line.show", "Show a line with its plan and its issues", LineRef, LineDetail),
  lineList: read("line.list", "List lines of work", ListInput, z.array(Line)),
  homeShow: read(
    "home.show",
    "Every line of work, section by section, in the developer's order",
    Empty,
    HomeView,
  ),
  planSet: write(
    "plan.set",
    "Set a line's plan: its steps, in order",
    z.strictObject({
      line: z.string(),
      steps: z.array(Text).min(1),
      /**
       * The ids of the critical path's steps as the writer last saw them: given, the plan is refused if they changed
       * meanwhile, so a sheet left open does not undo someone else's rewrite.
       */
      expect: z.array(z.number().int()).optional(),
    }),
    z.array(PlanStep),
  ),
  planStep: write(
    "plan.step",
    "Set one step of a line's plan to do, under way or done, by its address: 2, or 2a.1 on a branch",
    z.strictObject({
      line: z.string(),
      step: StepRef,
      /** The step's id, which stays put while addresses shift: given, it wins over the address. */
      stepId: z.number().int().optional(),
      status: PlanStepStatus,
    }),
    z.array(PlanStep),
  ),
  planBranch: write(
    "plan.branch",
    "Add a branch to a line's plan: steps that fork from one step and may hold up a later one",
    z.strictObject({
      line: z.string(),
      from: StepRef,
      holdsUp: StepRef.nullable().optional(),
      title: Text,
      steps: z.array(Text).min(1),
    }),
    z.array(PlanBranch),
  ),
  planBranchUpdate: write(
    "plan.branch.update",
    "Change a branch of a line's plan: the step it forks from, its title, what it holds up, or its steps",
    z.strictObject({
      line: z.string(),
      branch: z.string(),
      /** The branch's id, which stays put while addresses shift: given, it wins over the address. */
      id: z.number().int().optional(),
      /** The step it forks from now; never one of its own, or of a branch growing from it. */
      from: StepRef.optional(),
      title: Text.optional(),
      holdsUp: StepRef.nullable().optional(),
      steps: z.array(Text).min(1).optional(),
    }),
    z.array(PlanBranch),
  ),
  planBranchRemove: write(
    "plan.branch.remove",
    "Remove a branch from a line's plan; its issues go back to the step it forked from",
    z.strictObject({ line: z.string(), branch: z.string(), id: z.number().int().optional() }),
    z.array(PlanBranch),
  ),
  planPromote: write(
    "plan.promote",
    "Make a branch its own line: the developer places it, an agent proposes it",
    z.strictObject({
      line: z.string(),
      branch: z.string(),
      id: z.number().int().optional(),
      title: Text.optional(),
      doneWhen: Text,
      /** The developer's: where the new line goes. */
      where: z.enum(["working", "up_next", "tabled"]).optional(),
      reason: Text.optional(),
      /** An agent's: where it recommends the line goes, and why. */
      recommendation: LinePlacement.optional(),
      why: Text.optional(),
    }),
    Line,
  ),
  projectCreate: write(
    "project.create",
    "Create a project",
    z.strictObject({
      key: z.string(),
      name: Text,
      description: z.string().optional(),
      status: ProjectStatus.optional(),
      repo: RepoSlug.optional(),
      horizon: Horizon.optional(),
      targetDate: DateText.optional(),
    }),
    Project,
  ),
  projectUpdate: write(
    "project.update",
    "Update a project",
    z.strictObject({
      ref: z.string(),
      name: Text.optional(),
      description: z.string().optional(),
      status: ProjectStatus.optional(),
      repo: RepoSlug.nullable().optional(),
      horizon: Horizon.optional(),
      targetDate: DateText.nullable().optional(),
      ifVersion: IfVersion,
    }),
    Project,
  ),
  projectList: read("project.list", "List projects with stats", ListInput, z.array(ProjectCard)),

  issueCreate: write(
    "issue.create",
    "Create an issue, optionally wiring its dependencies at the same time",
    z.strictObject({
      project: z.string(),
      title: Text,
      body: z.string().optional(),
      status: IssueStatus.optional(),
      priority: Priority.optional(),
      assignee: z.string().optional(),
      labels: z.array(z.string()).optional(),
      milestone: z.string().optional(),
      line: z.string().optional(),
      /** Its plan step by address: 2, or 2a.1 on a branch. */
      step: StepRef.optional(),
      blocks: z.array(z.string()).optional(),
      blockedBy: z.array(z.string()).optional(),
      derivedFrom: z.array(z.string()).optional(),
    }),
    Issue,
  ),
  issueUpdate: write(
    "issue.update",
    "Update one or many issues",
    z.strictObject({
      refs: Refs,
      title: Text.optional(),
      body: z.string().optional(),
      status: IssueStatus.optional(),
      priority: Priority.optional(),
      assignee: z.string().nullable().optional(),
      addLabels: z.array(z.string()).optional(),
      removeLabels: z.array(z.string()).optional(),
      milestone: z.string().nullable().optional(),
      line: z.string().nullable().optional(),
      step: StepRef.nullable().optional(),
      ifVersion: IfVersion,
    }),
    z.array(Issue),
  ),
  issueList: read("issue.list", "List issues", ListInput, z.array(IssueCard)),
  issueClaim: write(
    "issue.claim",
    "Claim issues for the calling agent, failing if another agent holds them",
    z.strictObject({ refs: Refs, force: z.boolean().optional() }),
    z.array(Issue),
  ),
  issueRelease: write(
    "issue.release",
    "Release claimed issues",
    z.strictObject({ refs: Refs }),
    z.array(Issue),
  ),

  decisionAsk: write(
    "decision.ask",
    "Ask the developer for a decision",
    z.strictObject({
      title: Text,
      context: z.string().optional(),
      kind: DecisionKind.optional(),
      priority: Priority.optional(),
      project: z.string().optional(),
      options: z.array(OptionInput).optional(),
      recommendation: z.string().optional(),
      dueAt: DateText.optional(),
      blocks: z.array(z.string()).optional(),
      affects: z.array(z.string()).optional(),
      /** The line it is asked on. Default: the line the asker is on. */
      line: z.string().optional(),
      /** The issue it concerns. Default: the one the asker holds on that line. */
      issue: z.string().optional(),
      /** Why the recommendation. Required with one, on a line. */
      why: Text.optional(),
      /** Only on a line being worked on, and only for one of these reasons. */
      urgent: UrgentReason.optional(),
      /** A task whose outcome would settle this: the question waits behind it. */
      waitsFor: z.string().optional(),
    }),
    Decision,
  ),
  taskFile: write(
    "task.file",
    "File a task for the developer, anything done with their own hands (log in somewhere, plug something in, measure something; a pull request to merge is said ready with pr.ready_to_merge instead): optionally where, what to report, and the issue it frees",
    z.strictObject({
      title: Text,
      /** Where it is done, when that matters; a place not on the list yet is added to it. */
      place: z.string().optional(),
      /** What to send back, when something is; with none, Done needs no words. */
      outcome: Text.optional(),
      body: z.string().optional(),
      line: z.string().optional(),
      /** The issue it frees. Default: the one you hold on the line. */
      frees: z.string().optional(),
      /** Named outcomes, each sent back on its own, such as the five measurements a model assumes. */
      fields: z.array(Text).max(12).optional(),
    }),
    Issue,
  ),
  taskReply: write(
    "task.reply",
    "Reply to a task: the words go to whoever holds the issue it frees, else the line's owner, and the task stays open",
    z.strictObject({ ref: z.string(), body: Text }),
    Issue,
  ),
  taskDone: write(
    "task.done",
    "Done: report the task's outcome, which goes to whoever holds the issue it frees",
    z.strictObject({
      ref: z.string(),
      /** The outcome, or for a task with named outcomes, a note beside them. */
      result: Text.optional(),
      /** Each named outcome's value, all of them. */
      values: z.record(z.string(), z.string()).optional(),
    }),
    Issue,
  ),
  taskCant: write(
    "task.cant",
    "Can't do it: say why, which closes the task as not done",
    z.strictObject({ ref: z.string(), why: Text }),
    Issue,
  ),
  taskUpdate: write(
    "task.update",
    "Change an open task: its title, words, place, what to report, or its named outcomes",
    z.strictObject({
      ref: z.string(),
      title: Text.optional(),
      body: z.string().optional(),
      /** Where it is done; a place not on the list yet is added to it, and null takes the place away. */
      place: z.string().nullable().optional(),
      /** What to send back; null means nothing, so Done needs no words. */
      outcome: Text.nullable().optional(),
      fields: z.array(Text).max(12).optional(),
    }),
    Issue,
  ),
  placeList: read("place.list", "The places the developer does tasks, in their order", Empty, z.array(Place)),
  placeAdd: write("place.add", "Add a place", z.strictObject({ name: Text }), z.array(Place)),
  placeRemove: write("place.remove", "Remove a place", z.strictObject({ name: z.string() }), z.array(Place)),
  placeRename: write(
    "place.rename",
    "Rename a place; its open tasks move with it",
    z.strictObject({ name: z.string(), to: Text }),
    z.array(Place),
  ),
  placeMove: write(
    "place.move",
    "Put a place after another in the list, or first",
    z.strictObject({ name: Text, after: Text.nullable() }),
    z.array(Place),
  ),
  heldList: read(
    "held.list",
    "Questions and tasks held on a line, each saying whether it is still current",
    z.strictObject({ line: z.string() }),
    z.array(HeldItem),
  ),
  at: write(
    "at",
    "I'm at a place: home opens its tasks for a few hours; with no place, it leaves (the developer)",
    z.strictObject({ place: z.string().optional() }),
    AtView.nullable(),
  ),
  seen: write(
    "seen",
    "Mark a line as looked at, or every line with none, so the log's not-seen starts after now (the developer)",
    z.strictObject({ line: z.string().optional() }),
    z.object({ lines: z.number().int() }),
  ),
  taskAdd: write(
    "task.add",
    "Add a task of your own to a line you own, at a place or none",
    z.strictObject({
      line: z.string(),
      title: Text,
      place: z.string().optional(),
      body: z.string().optional(),
    }),
    Issue,
  ),
  noteAdd: write(
    "note.add",
    "Add a note to a line you own",
    z.strictObject({ line: z.string(), body: Text }),
    z.object({ line: z.string() }),
  ),
  heldWithdraw: write(
    "held.withdraw",
    "Withdraw held questions or tasks on your line that no longer stand",
    z.strictObject({ refs: z.array(z.string()).min(1), why: Text.optional() }),
    z.object({ withdrawn: z.array(z.string()) }),
  ),
  heldConfirm: write(
    "held.confirm",
    "Say held questions or tasks still stand, which makes them current for another 7 days",
    z.strictObject({ refs: z.array(z.string()).min(1) }),
    z.array(HeldItem),
  ),
  lineSummarize: write(
    "line.summarize",
    "Rewrite a line's summary and its headline, which stands alone (the owner)",
    z.strictObject({ ref: z.string(), headline: Text, summary: Text }),
    Line,
  ),
  lineDoneWhen: write(
    "line.done_when",
    "Set a line's done when (the developer), or propose a new one, with why (its agents)",
    z.strictObject({ ref: z.string(), doneWhen: Text, why: z.string().trim().min(1).optional() }),
    Line,
  ),
  lineUpdate: write(
    "line.update",
    "Rename a line, change the repos it works in, or, while it is proposed, what is recommended for it and why; its done when and summary have their own commands",
    z.strictObject({
      ref: z.string(),
      title: Text.optional(),
      repos: z.array(z.string()).optional(),
      recommendation: LinePlacement.optional(),
      why: Text.optional(),
      /** Only on a proposal; null takes it away. */
      urgent: UrgentReason.nullable().optional(),
    }),
    Line,
  ),
  lineDoneWhenAnswer: write(
    "line.done_when_answer",
    "Accept a proposed done when, or keep the one there is",
    z.strictObject({ ref: z.string(), accept: z.boolean() }),
    Line,
  ),
  lineProposeDone: write(
    "line.propose_done",
    "Propose that a line is done, saying why (the owner)",
    z.strictObject({ ref: z.string(), why: Text }),
    Line,
  ),
  lineNotYet: write(
    "line.not_yet",
    "Turn down a proposal that a line is done, saying what is missing; the owner hears it",
    z.strictObject({ ref: z.string(), why: Text.optional() }),
    Line,
  ),
  lineAcceptRecommended: write(
    "line.accept_recommended",
    "Place proposals where their agents recommend, all at once; folds are left for the developer",
    z.strictObject({ refs: z.array(z.string()).min(1) }),
    z.array(Line),
  ),
  lineOwn: write(
    "line.own",
    "I'll own it: the line becomes the developer's, and its agents wind down",
    z.strictObject({ ref: z.string() }),
    Line,
  ),
  lineHand: write(
    "line.hand",
    "Hand a line the developer owns back to the agents, naming its repos if it has none",
    z.strictObject({ ref: z.string(), repos: z.array(z.string()).optional() }),
    Line,
  ),
  decisionNotUrgent: write(
    "decision.not_urgent",
    "Send an urgent question back to its place in the line order",
    z.strictObject({ ref: z.string() }),
    Decision,
  ),
  lineTell: write(
    "line.tell",
    "Tell a line's owner something, or whoever holds an issue on it; with no words it is a nudge",
    z.strictObject({ line: z.string(), body: z.string(), issue: z.string().optional() }),
    z.object({ line: z.string(), to: z.string().nullable() }),
  ),
  agentWakes: read(
    "agent.wakes",
    "Asleep agents with something waiting for them, and how to wake each",
    Empty,
    z.array(AgentWake),
  ),
  agentWaking: read(
    "agent.waking",
    "Wakes whose end is not recorded, which the server settles: each one's process, when it began, and whether its agent was stopped since",
    Empty,
    z.array(RunningWake),
  ),
  agentWoken: write(
    "agent.woken",
    "Record a wake: that it began, its process, how it ended, or that it failed, which makes the agent gone",
    z.strictObject({
      name: z.string(),
      /** It could not reach the session: the agent is gone. */
      error: z.string().optional(),
      /** Its process was spawned, with this id, and runs until its end is recorded. */
      pid: z.number().int().optional(),
      /**
       * Its process ended: by itself, killed at its deadline, or ended by the server for the developer's Stop, having
       * reached the session each way. One killed at its deadline is woken again to carry on.
       */
      ended: WakeEnd.exclude(["error"]).optional(),
    }),
    AgentView,
  ),
  decisionUpdate: write(
    "decision.update",
    "Refine a question, whatever it stands at; once answered, its options must keep the one chosen",
    z.strictObject({
      ref: z.string(),
      title: Text.optional(),
      context: z.string().optional(),
      kind: DecisionKind.optional(),
      priority: Priority.optional(),
      project: z.string().nullable().optional(),
      /** The line it is on; null leaves it on none. An issue given with it must be on that line. */
      line: z.string().nullable().optional(),
      /** The issue it is about, which puts it on that issue's line; null keeps its line and no issue. */
      issue: z.string().nullable().optional(),
      options: z.array(OptionInput).optional(),
      recommendation: z.string().nullable().optional(),
      /** Why the recommendation: a question on a line needs one. */
      why: Text.optional(),
      dueAt: DateText.nullable().optional(),
      ifVersion: IfVersion,
    }),
    Decision,
  ),
  decisionResolve: write(
    "decision.resolve",
    "Record the outcome of a decision",
    z.strictObject({
      ref: z.string(),
      option: z.string().nullable().optional(),
      note: z.string().nullable().optional(),
      channel: Channel.optional(),
      decidedAt: DateText.optional(),
      sourceUrl: z.string().optional(),
      force: z.boolean().optional(),
    }),
    Decision,
  ),
  decisionResolveBatch: write(
    "decision.resolve_batch",
    "Record many outcomes at once, from items or from lines such as `D-3 a Went with postgres`",
    z.strictObject({
      items: z.array(ResolveItem).optional(),
      text: z.string().optional(),
      channel: Channel.optional(),
    }),
    ResolveBatchResult,
  ),
  decisionRecord: write(
    "decision.record",
    "Log a decision already made elsewhere; on a line, the developer's, or an agent's quoting them",
    z.strictObject({
      title: Text,
      chosen: Text,
      note: z.string().optional(),
      context: z.string().optional(),
      kind: DecisionKind.optional(),
      project: z.string().optional(),
      decidedAt: DateText.optional(),
      sourceUrl: z.string().optional(),
      affects: z.array(z.string()).optional(),
      blocks: z.array(z.string()).optional(),
      /** The line it was settled for. Default: the line the relaying agent is on. */
      line: z.string().optional(),
      /** The issue it concerns. Default: the one the relaying agent holds on that line. */
      issue: z.string().optional(),
    }),
    Decision,
  ),
  decisionReopen: write(
    "decision.reopen",
    "Reopen a decision",
    z.strictObject({ ref: z.string(), note: z.string().optional() }),
    Decision,
  ),
  decisionPostpone: write(
    "decision.postpone",
    "Push an open decision to the bottom of the queue without answering it, or undo that",
    z.strictObject({ ref: z.string(), undo: z.boolean().optional() }),
    Decision,
  ),
  decisionInbox: read(
    "decision.inbox",
    "Answers the calling agent has not picked up yet, or every agent's with all",
    z.strictObject({ all: z.boolean().optional() }),
    z.array(Decision),
  ),
  decisionPickup: write(
    "decision.pickup",
    "Acknowledge an answer, taking it out of the inbox",
    z.strictObject({ ref: z.string() }),
    Decision,
  ),
  decisionReport: write(
    "decision.report",
    "Say what became of an answer: done, or only partly",
    z.strictObject({ ref: z.string(), status: DecisionReportStatus, note: Text }),
    Decision,
  ),
  decisionWakes: read(
    "decision.wakes",
    "Answered questions on no line whose asker can be woken and has not been yet, with where to wake it",
    z.strictObject({}),
    z.array(Decision),
  ),
  decisionWoken: write(
    "decision.woken",
    "Record that a wake was attempted, and why it failed if it did",
    z.strictObject({ ref: z.string(), error: z.string().optional() }),
    Decision,
  ),
  decisionWithdraw: write(
    "decision.withdraw",
    "Withdraw an open decision that is no longer needed",
    z.strictObject({ ref: z.string(), note: z.string().optional() }),
    Decision,
  ),
  decisionSupersede: write(
    "decision.supersede",
    "Mark a decision as replaced by another",
    z.strictObject({ ref: z.string(), by: z.string(), note: z.string().optional() }),
    Decision,
  ),
  decisionList: read("decision.list", "List decisions", ListInput, z.array(Decision)),
  decisionQueue: read(
    "decision.queue",
    "Open decisions, most important first, with the reasons for the ranking",
    ListInput,
    z.array(DecisionCard),
  ),

  prUpsert: write("pr.upsert", "Create or update a pull request", PrInput, PullRequest),
  prReadyToMerge: write(
    "pr.ready_to_merge",
    "Say a pull request is ready to merge, by your own judgment, which queues it at the back of its repo's merge queue if it is not queued; ready false takes the state back",
    z.strictObject({
      /** PR-12, or owner/repo#12. */
      ref: z.string().min(1),
      /** False takes it back. Default: true. */
      ready: z.boolean().optional(),
      /** Why it is ready, which the developer reads beside it. */
      why: z.string().optional(),
    }),
    QueuePlace,
  ),
  prState: write(
    "pr.state",
    "Set the state of a pull request in your own words: a kind (ready, working, waiting, blocked), a short label, and detail. Ready queues it",
    z.strictObject({
      /** PR-12, or owner/repo#12. */
      ref: z.string().min(1),
      kind: PrStateKind,
      /** Your own short words, shown as the state: "Fixing conflict". Default: the kind's own words. */
      label: z.string().trim().max(80).optional(),
      /** As long as it needs, in markdown. */
      detail: z.string().optional(),
    }),
    QueuePlace,
  ),
  queueAdd: write(
    "queue.add",
    "Put a pull request at the back of its repo's merge queue",
    z.strictObject({ ref: z.string().min(1), why: z.string().optional() }),
    QueuePlace,
  ),
  queueOut: write(
    "queue.out",
    "Take a pull request out of its repo's merge queue; its agent is told why",
    z.strictObject({ ref: z.string().min(1), why: z.string().optional() }),
    QueuePlace,
  ),
  queueMove: write(
    "queue.move",
    "Move an entry in its repo's merge queue, with a reason every agent and the developer reads; the agents whose entries moved are told",
    z
      .strictObject({
        ref: z.string().min(1),
        before: z.string().optional(),
        after: z.string().optional(),
        first: z.boolean().optional(),
        last: z.boolean().optional(),
        why: Text,
      })
      .refine(
        (input) =>
          [
            input.before !== undefined,
            input.after !== undefined,
            input.first === true,
            input.last === true,
          ].filter(Boolean).length === 1,
        { error: "Say where: one of before, after, first or last" },
      ),
    QueuePlace,
  ),
  queueHold: write(
    "queue.hold",
    "Hold a repo's merge queue, with a reason the developer sees first",
    z.strictObject({ repo: z.string().min(1), why: Text }),
    RepoQueue,
  ),
  queueResume: write(
    "queue.resume",
    "Resume a held merge queue",
    z.strictObject({ repo: z.string().min(1), why: z.string().optional() }),
    RepoQueue,
  ),
  queueSet: write(
    "queue.set",
    "Set a repo's merge method, used by the Merge button, and a command run after each merge: an argument list run with no shell, in an absolute folder; null clears it",
    z.strictObject({
      repo: z.string().min(1),
      mergeMethod: MergeMethod.optional(),
      afterMerge: z
        .strictObject({
          argv: z.array(z.string().min(1)).min(1, { error: "Give the command and its arguments" }),
          in: z.string().refine((path) => path.startsWith("/"), { error: "An absolute folder" }),
        })
        .nullable()
        .optional(),
    }),
    RepoQueue,
  ),
  queueShow: read(
    "queue.show",
    "Each repo's merge queue in order, with every entry's state, the facts beside it, and open pull requests not queued",
    z.strictObject({ repo: z.string().optional() }),
    z.array(RepoQueue),
  ),
  queueFacts: write(
    "queue.facts",
    "Record what the server found against main: conflicts, how far behind, overlaps between queued entries, and main's checks",
    z.strictObject({
      repo: z.string().min(1),
      /** In a checkout on this machine, exactly, or from GitHub's flag. */
      source: z.enum(["git", "github"]),
      /** The merge that brought these facts, when one did. */
      since: z.string().nullable(),
      prs: z.array(
        z.strictObject({
          ref: z.string(),
          conflicts: z.array(z.string()),
          behindBy: z.number().int().nullable(),
        }),
      ),
      /** Every overlap between queued entries, replacing those found before; left out, they stay as they are. */
      overlaps: z
        .array(z.strictObject({ a: z.string(), b: z.string(), files: z.array(z.string()).min(1) }))
        .optional(),
      main: z.strictObject({ sha: z.string().nullable(), checks: PrChecks }).optional(),
      /** The owed check these facts answer, as the server read it before checking; a later ask stays owed. */
      checked: z.string().nullable().optional(),
    }),
    RepoQueue,
  ),
  queueAfterMerge: write(
    "queue.after_merge",
    "Record how a repo's after-merge command went",
    z.strictObject({
      repo: z.string().min(1),
      pr: z.string().nullable(),
      exitCode: z.number().int(),
      output: z.string(),
    }),
    RepoQueue,
  ),
  prSync: write(
    "pr.sync",
    "Report the state of many pull requests at once",
    z.strictObject({
      prs: z.array(PrInput),
      /** Repos this sync reached. Clears any failure recorded for them. */
      repos: z.array(z.string()).optional(),
      /** Repos it could not reach, shown in the dashboard: a silent failure means quietly stale PR status. */
      failures: z.array(z.strictObject({ repo: z.string(), error: z.string() })).optional(),
    }),
    z.object({
      synced: z.number().int(),
      changed: z.array(z.string()),
      /** Those that merged in this sync, for the server's conflict check and after-merge command. */
      merged: z.array(z.string()),
    }),
  ),
  prList: read("pr.list", "List pull requests, those needing attention first", ListInput, z.array(PrCard)),

  ideaList: read("idea.list", "List ideas", ListInput, z.array(Idea)),

  milestoneList: read("milestone.list", "List milestones", ListInput, z.array(Milestone)),

  linkAdd: write(
    "link.add",
    "Connect two items in the dependency network",
    z.strictObject({ from: z.string(), rel: LinkRel, to: z.string() }),
    Link,
  ),
  linkRemove: write(
    "link.remove",
    "Remove a connection",
    z.strictObject({ from: z.string(), rel: LinkRel, to: z.string() }),
    z.object({ removed: z.boolean() }),
  ),
  linkList: read(
    "link.list",
    "List connections of an item",
    z.strictObject({ ref: z.string() }),
    z.array(Link),
  ),
  linkGraph: read(
    "link.graph",
    "Walk the dependency network around an item",
    z.strictObject({ ref: z.string(), depth: z.number().int().min(1).max(6).optional() }),
    LinkGraph,
  ),

  updatePost: write(
    "update.post",
    "Post a status update to the feed",
    z.strictObject({
      body: Text,
      target: z.string().optional(),
      project: z.string().optional(),
      level: UpdateLevel.optional(),
    }),
    StatusUpdate,
  ),
  updateList: read("update.list", "List status updates", ListInput, z.array(StatusUpdate)),

  driftList: read(
    "drift.list",
    "List drift; open drift only unless the query says otherwise",
    ListInput,
    z.array(Drift),
  ),
  driftAck: write(
    "drift.ack",
    "Clear drift: either you updated the target, or you checked and nothing needs updating",
    z.strictObject({
      refs: z.array(z.string()).optional(),
      target: z.string().optional(),
      mode: z.enum(["updated", "verified"]),
      note: Text,
      force: z.boolean().optional(),
    }),
    DriftAckResult,
  ),
  driftClaim: write(
    "drift.claim",
    "Take drift for the calling agent, so that other agents leave it alone",
    z.strictObject({ refs: Refs, force: z.boolean().optional() }),
    z.array(Drift),
  ),
  driftScan: write(
    "drift.scan",
    "Re-evaluate every drift rule now, including the time-based ones",
    Empty,
    z.object({ open: z.number().int() }),
  ),

  feedList: read(
    "feed.list",
    "Read the feed, newest first",
    z.strictObject({
      query: z.string().optional(),
      view: z.string().optional(),
      before: z.number().int().optional(),
      after: z.number().int().optional(),
      limit: z.number().int().positive().max(500).optional(),
      /** Only what changed on a line since the developer last looked at it, and never the developer's own doing. */
      unseen: z.boolean().optional(),
    }),
    FeedPage,
  ),

  viewSave: write(
    "view.save",
    "Save a named filter",
    z.strictObject({ name: z.string().min(1), query: z.string() }),
    View,
  ),
  viewRename: write(
    "view.rename",
    "Rename a saved filter; its filter stays",
    z.strictObject({ name: z.string(), to: z.string().trim().min(1) }),
    View,
  ),
  viewList: read("view.list", "List saved filters", Empty, z.array(View)),
  viewRemove: write(
    "view.remove",
    "Remove a saved filter",
    z.strictObject({ name: z.string() }),
    z.object({ removed: z.boolean() }),
  ),

  watchCreate: write(
    "watch.create",
    "Register a watch",
    z.strictObject({
      spec: WatchSpec,
      name: z.string().optional(),
      since: z.number().int().optional(),
      follow: z.boolean().optional(),
      ephemeral: z.boolean().optional(),
    }),
    Watch,
  ),
  watchCheck: write(
    "watch.check",
    "Evaluate watches once without waiting. Also counts as a heartbeat",
    z.strictObject({ refs: Refs }),
    z.array(WatchResult),
  ),
  watchList: read(
    "watch.list",
    "List watches",
    z.strictObject({ all: z.boolean().optional(), agent: z.string().optional() }),
    z.array(Watch),
  ),
  watchCancel: write(
    "watch.cancel",
    "Cancel watches",
    z.strictObject({ refs: Refs }),
    z.object({ cancelled: z.array(z.string()) }),
  ),

  agentList: read("agent.list", "Every agent: its state, repo, line and role", Empty, z.array(AgentView)),
  agentRegister: write(
    "agent.register",
    "Say how to wake you (or that you cannot be woken), and which repo you serve when your checkout's remote does not say",
    z.strictObject({ wake: WakeAddress.nullable().optional(), repo: z.string().optional() }),
    AgentView,
  ),
  agentStop: write(
    "agent.stop",
    "Stop an agent: its claims end and every write under its name is refused until lifted",
    z.strictObject({ name: z.string(), reason: Text.optional() }),
    AgentView,
  ),
  agentRelease: write(
    "agent.release",
    "End an agent's claim on a line, or on every line it is on, such as one that went quiet; it may take lines again",
    z.strictObject({ name: z.string(), line: z.string().optional() }),
    AgentView,
  ),
  agentLift: write("agent.lift", "Lift an agent's stop", z.strictObject({ name: z.string() }), AgentView),
  lineTake: write(
    "line.take",
    "Take a line: by ref, which adds it to any lines you are on, or with none the line you should work on next. Says what to do next",
    z.strictObject({ ref: z.string().optional() }),
    TakeResult,
  ),
  lineRelease: write(
    "line.release",
    "Leave a line, by ref, or your only line. A scoper that leaves a done when and a plan leaves it scoped",
    z.strictObject({ ref: z.string().optional() }),
    z.object({ line: z.string().nullable() }),
  ),
  agentNote: write(
    "agent.note",
    "Say what the calling agent is working on",
    z.strictObject({ note: z.string().nullable() }),
    Agent,
  ),

  next: read(
    "next",
    "What the calling agent should do next: drift, decisions, claimed work, PRs, ready issues",
    z.strictObject({
      agent: z.string().optional(),
      project: z.string().optional(),
      limit: z.number().int().positive().max(100).optional(),
    }),
    NextWork,
  ),
  entityShow: read(
    "entity.show",
    "Show any item by ref, with links, drift and history",
    z.strictObject({ ref: z.string() }),
    EntityDetail,
  ),
  entityFind: read(
    "entity.find",
    "Search current state across every kind of item",
    ListInput,
    z.array(EntitySummary),
  ),

  dashboardBootstrap: read(
    "dashboard.bootstrap",
    "Everything the dashboard needs for first paint",
    z.strictObject({ view: z.string().optional(), query: z.string().optional() }),
    Bootstrap,
  ),
  systemFields: read(
    "system.fields",
    "Describe the query language fields",
    Empty,
    z.array(z.object({ name: z.string(), description: z.string() })),
  ),
};

export const ErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  hint: z.string().nullable(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Every op response. `driftOpened` tells a writer immediately what its change just put out of date. */
export const OpEnvelope = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    data: z.unknown(),
    driftOpened: z.array(Drift),
    cursor: z.number().int(),
    /** What the calling agent must hear. Older servers send none. */
    notices: z.array(Notice).default([]),
  }),
  z.object({ ok: z.literal(false), error: ErrorBody }),
]);
export type OpEnvelope = z.infer<typeof OpEnvelope>;

export const BatchOp = z.strictObject({
  op: z.string(),
  input: z.unknown().optional(),
  /** Later ops can use `$alias.field` in their input to refer to this op's output. */
  as: z.string().optional(),
});
export type BatchOp = z.infer<typeof BatchOp>;

export const BatchRequest = z.strictObject({
  ops: z.array(BatchOp).min(1),
  /** All-or-nothing by default. With false, each op stands alone and failures are reported per op. */
  atomic: z.boolean().optional(),
});
export type BatchRequest = z.infer<typeof BatchRequest>;

export const BatchResult = z.object({
  ok: z.boolean(),
  results: z.array(
    z.object({
      op: z.string(),
      ok: z.boolean(),
      data: z.unknown(),
      error: ErrorBody.nullable(),
    }),
  ),
  driftOpened: z.array(Drift),
  cursor: z.number().int(),
  /** What the calling agent must hear, as on any other reply. */
  notices: z.array(Notice).default([]),
});
export type BatchResult = z.infer<typeof BatchResult>;

export const WatchWaitRequest = z.strictObject({
  refs: Refs,
  /** Server-side hold in milliseconds. Long polls are capped; clients simply poll again. */
  holdMs: z.number().int().min(0).max(25_000).optional(),
});
export type WatchWaitRequest = z.infer<typeof WatchWaitRequest>;

export const WatchWaitResponse = z.object({
  fired: z.boolean(),
  results: z.array(WatchResult),
  cursor: z.number().int(),
  /** What the waiting agent must hear, as on any other reply. */
  notices: z.array(Notice).default([]),
});
export type WatchWaitResponse = z.infer<typeof WatchWaitResponse>;
