import { isatty } from "node:tty";
import type {
  AgentView,
  Decision,
  DecisionCard,
  Drift,
  EntityDetail,
  EntitySummary,
  FeedEvent,
  HomeView,
  Idea,
  Issue,
  IssueCard,
  Line,
  Notice,
  TakeResult,
  LineDetail,
  Link,
  Milestone,
  NextWork,
  PrCard,
  ProjectCard,
  PullRequest,
  QueueEntry,
  QueuePlace,
  RepoQueue,
  StatusUpdate,
  View,
  PlanBranch,
  PlanNode,
  Watch,
  WatchResult,
} from "@octotrack/core";
import { currentStep, githubVerdict, ordinal, planTree } from "@octotrack/core";

// Asked of file descriptor 1, not of process.stdout, which in Bun would make the pipe non-blocking. What octo prints
// arrives whole either way: see write.ts.
const useColor = isatty(1) && process.env.NO_COLOR === undefined;

function paint(code: number, text: string): string {
  return useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
}
export const dim = (text: string) => paint(2, text);
export const bold = (text: string) => paint(1, text);
export const red = (text: string) => paint(31, text);
export const green = (text: string) => paint(32, text);
export const yellow = (text: string) => paint(33, text);
export const cyan = (text: string) => paint(36, text);

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function visibleLength(text: string): number {
  return text.replace(ANSI, "").length;
}

export function table(rows: readonly (readonly string[])[]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, visibleLength(cell));
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, index) =>
          index === row.length - 1 ? cell : cell + " ".repeat((widths[index] ?? 0) - visibleLength(cell)),
        )
        .join("  "),
    )
    .join("\n");
}

function statusColor(status: string): string {
  switch (status) {
    case "done":
    case "decided":
    case "merged":
    case "passing":
    case "approved":
    case "verified":
    case "updated":
      return green(status);
    case "failing":
    case "blocked":
    case "changes_requested":
    case "open":
      return yellow(status);
    default:
      return status;
  }
}

function when(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

function orNothing(lines: readonly string[], what: string): string {
  return lines.length === 0 ? dim(`No ${what}.`) : lines.join("\n");
}

export function renderIssues(cards: readonly IssueCard[]): string {
  if (cards.length === 0) return dim("No issues.");
  return table(
    cards.map((card) => [
      bold(card.issue.ref),
      statusColor(card.issue.status),
      card.issue.priority,
      card.issue.assignee === null ? dim("-") : `@${card.issue.assignee}`,
      card.issue.title +
        (card.blockedBy.length > 0 ? yellow(` [blocked by ${card.blockedBy.join(", ")}]`) : "") +
        (card.openDrift > 0 ? red(` [${card.openDrift} drift]`) : ""),
    ]),
  );
}

export function renderIssueLines(issues: readonly Issue[]): string {
  return table(issues.map((issue) => [bold(issue.ref), statusColor(issue.status), issue.title]));
}

export function renderProjects(cards: readonly ProjectCard[]): string {
  if (cards.length === 0) return dim("No projects.");
  return table(
    cards.map(({ project, stats }) => [
      bold(project.ref),
      statusColor(project.status),
      `${stats.issuesClosed}/${stats.issuesTotal} done`,
      `${stats.openDecisions} decisions`,
      `${stats.openPrs} PRs`,
      `${stats.openDrift} drift`,
      project.name,
    ]),
  );
}

export function renderDecisionBlock(decision: Decision): string {
  const lines = [
    `${bold(decision.ref)} ${statusColor(decision.status)}  ${decision.kind}  ${decision.priority}  ${dim(`asked by ${decision.requestedBy}`)}`,
    bold(decision.title),
  ];
  if (decision.context !== "") lines.push("", decision.context);
  if (decision.options.length > 0) {
    lines.push("");
    for (const option of decision.options) {
      const markers = [
        option.key === decision.recommendation ? cyan("recommended") : null,
        option.key === decision.chosenOption ? green("chosen") : null,
      ].filter((item) => item !== null);
      const description = option.description === "" ? "" : dim(` - ${option.description}`);
      lines.push(
        `  ${bold(option.key)}  ${option.label}${description}${markers.length > 0 ? `  ${markers.join(" ")}` : ""}`,
      );
    }
  }
  if (decision.status === "decided") {
    const parts = [
      `Decided by ${decision.decidedBy ?? "?"}`,
      decision.decidedAt === null ? null : when(decision.decidedAt),
      `via ${decision.channel ?? "?"}`,
    ].filter((item) => item !== null);
    lines.push("", green(parts.join(", ")));
    if (decision.resolutionNote !== null) lines.push(decision.resolutionNote);
    if (decision.sourceUrl !== null) lines.push(dim(decision.sourceUrl));
    if (decision.reportStatus !== null) {
      lines.push(
        "",
        `${decision.reportStatus === "done" ? "Carried out" : "Partly carried out"}: ${decision.reportNote ?? ""}`,
      );
    }
    if (decision.wakeError !== null) lines.push(dim(`Wake failed: ${decision.wakeError}`));
  }
  return lines.join("\n");
}

export function renderInbox(decisions: readonly Decision[]): string {
  if (decisions.length === 0) return dim("Nothing waiting for you.");
  const blocks = decisions.map((decision) => renderDecisionBlock(decision)).join("\n\n");
  return `${blocks}\n\n${dim('Acknowledge with octo decision pickup <REF>, then octo decision report <REF> "what you did".')}`;
}

export function renderDecisions(decisions: readonly Decision[]): string {
  if (decisions.length === 0) return dim("No decisions.");
  return table(
    decisions.map((decision) => [
      bold(decision.ref),
      statusColor(decision.status),
      decision.kind,
      decision.priority,
      decision.title,
    ]),
  );
}

export function renderQueue(cards: readonly DecisionCard[]): string {
  if (cards.length === 0) return dim("Nothing needs a decision.");
  return cards
    .map((card) => {
      const options = card.decision.options
        .map((option) => (option.key === card.decision.recommendation ? cyan(option.key) : option.key))
        .join("/");
      const reasons = card.reasons.length === 0 ? "" : yellow(` ${card.reasons.join(", ")}`);
      return `${bold(card.decision.ref)} ${card.decision.title}${options === "" ? "" : dim(` [${options}]`)}${reasons}`;
    })
    .join("\n");
}

function prLine(card: PrCard): string[] {
  const { pr } = card;
  return [
    bold(pr.ref),
    `${pr.repo}#${pr.number}`,
    statusColor(pr.state),
    `checks:${statusColor(pr.checks)}`,
    `review:${statusColor(pr.review)}`,
    (pr.stateKind === null ? "" : `${cyan(pr.stateLabel ?? pr.stateKind)} `) +
      pr.title +
      (card.attention.length > 0 ? yellow(` [${card.attention.join(", ")}]`) : ""),
  ];
}

export function renderPrs(cards: readonly PrCard[]): string {
  return cards.length === 0 ? dim("No pull requests.") : table(cards.map(prLine));
}

/** One pull request, with the state its agent set: its own words, the kind, who said it and its detail. */
export function renderPr(pr: PullRequest): string {
  const head = `${bold(pr.ref)} ${pr.repo}#${pr.number} ${statusColor(pr.state)}: ${pr.title}`;
  if (pr.stateKind === null) return head;
  const detail = pr.stateDetail === null ? "" : `\n  ${pr.stateDetail.split("\n").join("\n  ")}`;
  return `${head}\n  ${cyan(pr.stateLabel ?? pr.stateKind)} ${dim(`(${pr.stateKind}), says ${pr.stateBy ?? "someone"}`)}${detail}`;
}

/** Where a pull request stands in its repo's queue after a write: its place, what is ahead, and what it overlaps. */
export function renderPlace(place: QueuePlace): string {
  const lines = [renderPr(place.pr)];
  if (place.queue !== null && place.place === null) {
    lines.push(dim(`Not in ${place.queue}'s queue. Queue it: octo queue add ${place.pr.ref}`));
  } else if (place.queue !== null && place.place !== null) {
    const ahead = place.ahead.map((entry) => {
      const who = [entry.line, entry.agent].filter((part) => part !== null).join(", ");
      return who === "" ? entry.ref : `${entry.ref} (${who})`;
    });
    lines.push(
      `${ordinal(place.place)} of ${place.of} in ${place.queue}'s queue${ahead.length === 0 ? "" : `, after ${ahead.join(", ")}`}`,
    );
  }
  for (const overlap of place.overlaps) {
    lines.push(yellow(`${place.pr.ref} and ${overlap.with} will conflict in ${overlap.files.join(", ")}`));
  }
  // Said ready while GitHub already refuses it: told in this reply, as a later refusal is told by notice (D20).
  const github = githubVerdict(place.pr);
  if (place.pr.stateKind === "ready" && github.merges === "no") {
    lines.push(red(`GitHub won't merge it: ${github.reason ?? ""}`));
  }
  return lines.join("\n");
}

/** What Octotrack sees about a queued pull request, beside the state its agent set. Mergeable carries nothing. */
function queueFacts(entry: QueueEntry): string[] {
  const { pr } = entry;
  const facts: string[] = [];
  if (entry.github.merges === "no") facts.push(red(`GitHub won't merge it: ${entry.github.reason ?? ""}`));
  if (entry.github.merges === "unknown" && pr.stateKind === "ready") facts.push(dim("GitHub: not known yet"));
  if (pr.conflictFiles.length > 0) {
    const since = pr.conflictSince === null ? "" : ` since ${pr.conflictSince} merged`;
    facts.push(yellow(`conflicts with main${since}: ${pr.conflictFiles.join(", ")}`));
  } else if (pr.mergeable === "conflicting") {
    facts.push(yellow("conflicts with main, GitHub says"));
  }
  if (pr.behindBy !== null && pr.behindBy > 0) facts.push(`${pr.behindBy} behind main`);
  if (pr.checks === "failing" || pr.checks === "pending") facts.push(`checks ${statusColor(pr.checks)}`);
  for (const overlap of entry.overlaps) {
    facts.push(yellow(`will conflict with ${overlap.with} in ${overlap.files.join(", ")}`));
  }
  if (entry.pushedSince) facts.push("pushed to since its state was set");
  return facts;
}

function renderRepoQueue(queue: RepoQueue): string {
  const head = `${bold(queue.repo)} ${queue.name}${queue.github === null ? "" : dim(` ${queue.github}`)}`;
  const lines = [`${head} ${dim(`· ${queue.willMerge} ready that GitHub will merge`)}`];
  if (queue.held !== null)
    lines.push(yellow(`Held by ${queue.held.by} since ${queue.held.at}: ${queue.held.why}`));
  if (queue.main.checks === "failing") {
    const since = queue.main.lastMerged === null ? "" : ` since ${queue.main.lastMerged} merged`;
    lines.push(red(`main's checks fail${since}`));
  }
  const run = queue.afterMergeRun;
  if (run !== null && run.exitCode !== 0) {
    const last = run.output.trim().split("\n").at(-1) ?? "";
    lines.push(
      red(
        `The after-merge command failed with ${run.exitCode}${run.pr === null ? "" : ` after ${run.pr}`}: ${last}`,
      ),
    );
  }
  if (queue.entries.length === 0) lines.push(dim("  Nothing queued."));
  for (const entry of queue.entries) {
    const { pr } = entry;
    const who = [entry.line, entry.agent].filter((part) => part !== null).join(" ");
    lines.push(
      `  ${entry.place}. ${bold(pr.ref)} #${pr.number} ${pr.stateLabel === null ? dim("no state") : cyan(pr.stateLabel)}${who === "" ? "" : dim(` ${who}`)}: ${pr.title}`,
    );
    const facts = queueFacts(entry);
    if (facts.length > 0) lines.push(`     ${facts.join(dim(" · "))}`);
    if (pr.stateDetail !== null) lines.push(dim(`     ${pr.stateDetail.split("\n")[0] ?? ""}`));
  }
  if (queue.open.length > 0) {
    lines.push(
      dim(`  Not queued: ${queue.open.map((pr) => `${pr.ref} #${pr.number} ${pr.title}`).join("; ")}`),
    );
  }
  if (queue.mergedToday.length > 0) {
    lines.push(
      dim(`  Merged in the last day: ${queue.mergedToday.map((pr) => `${pr.ref} #${pr.number}`).join(", ")}`),
    );
  }
  const after = queue.settings.afterMerge;
  lines.push(
    dim(
      `  Merge method ${queue.settings.mergeMethod}${after === null ? "" : `; after a merge, ${after.argv.join(" ")} in ${after.in}`}; conflicts from ${queue.conflictsFrom === "git" ? "the checkout here" : "GitHub, without files"}`,
    ),
  );
  return lines.join("\n");
}

export function renderQueues(queues: readonly RepoQueue[]): string {
  return queues.length === 0
    ? dim("No repo with a GitHub name, so no queue.")
    : queues.map(renderRepoQueue).join("\n\n");
}

export function renderIdeas(ideas: readonly Idea[]): string {
  if (ideas.length === 0) return dim("No ideas.");
  return table(ideas.map((idea) => [bold(idea.ref), statusColor(idea.status), idea.horizon, idea.title]));
}

export function renderMilestones(milestones: readonly Milestone[]): string {
  if (milestones.length === 0) return dim("No milestones.");
  return table(
    milestones.map((milestone) => [
      bold(milestone.ref),
      milestone.project,
      statusColor(milestone.status),
      milestone.targetDate?.slice(0, 10) ?? "-",
      milestone.title,
    ]),
  );
}

export function renderLinks(links: readonly Link[]): string {
  if (links.length === 0) return dim("No links.");
  return table(links.map((link) => [link.fromRef, dim(link.rel), link.toRef]));
}

export function renderDriftList(drifts: readonly Drift[]): string {
  if (drifts.length === 0) return green("No drift. Everything is consistent.");
  return drifts
    .map((drift) => {
      const closed =
        drift.status === "open"
          ? ""
          : ` ${statusColor(drift.status)}${drift.note === null ? "" : `: ${drift.note}`}`;
      return `${bold(drift.ref)} ${dim(drift.rule)}${closed}\n  ${drift.message}\n  ${dim(drift.suggestion)}`;
    })
    .join("\n");
}

export function renderDriftNotice(drifts: readonly Drift[]): string {
  if (drifts.length === 0) return "";
  const lines = drifts.map((drift) => `  ${bold(drift.ref)} ${drift.message}\n  ${dim(drift.suggestion)}`);
  return `${yellow(`This change opened ${drifts.length} drift:`)}\n${lines.join("\n")}`;
}

export function renderEvents(events: readonly FeedEvent[]): string {
  if (events.length === 0) return dim("No events.");
  return events.map(renderEvent).join("\n");
}

export function renderEvent(event: FeedEvent): string {
  return `${dim(when(event.ts))} ${cyan(event.actor)} ${event.summary}`;
}

export function renderSummaries(items: readonly EntitySummary[]): string {
  if (items.length === 0) return dim("Nothing found.");
  return table(items.map((item) => [bold(item.ref), dim(item.kind), statusColor(item.status), item.title]));
}

export function renderViews(views: readonly View[]): string {
  return table(
    views.map((view) => [
      bold(view.name),
      view.builtin ? dim("builtin") : "saved",
      view.query || dim("(all)"),
    ]),
  );
}

export function renderWatches(watches: readonly Watch[]): string {
  if (watches.length === 0) return dim("No watches.");
  return table(
    watches.map((watch) => [
      bold(watch.ref),
      watch.name ?? "-",
      `@${watch.agent}`,
      watch.waiting ? yellow("waiting") : statusColor(watch.status),
      watch.spec.clauses.map((clause) => clause.query).join(watch.spec.require === "all" ? " AND " : " OR "),
    ]),
  );
}

export function renderWatchResults(results: readonly WatchResult[]): string {
  return results
    .map((result) => {
      const lines = [
        `${bold(result.name ?? result.watch)} ${result.fired ? green("fired") : dim("not yet")}`,
      ];
      for (const clause of result.clauses) {
        if (result.fired && !clause.satisfied) continue;
        for (const event of clause.events) lines.push(`  ${renderEvent(event)}`);
        for (const entity of clause.entities)
          lines.push(`  ${entity.ref} ${statusColor(entity.status)} ${entity.title}`);
      }
      return lines.join("\n");
    })
    .join("\n");
}

export function renderUpdate(update: StatusUpdate): string {
  return `${bold(update.ref)} ${update.level}: ${update.body}`;
}

export function renderUpdates(updates: readonly StatusUpdate[]): string {
  if (updates.length === 0) return dim("No updates.");
  return updates
    .map((update) => `${dim(when(update.createdAt))} ${cyan(update.actor)} [${update.level}] ${update.body}`)
    .join("\n");
}

export function renderNext(next: NextWork): string {
  const sections: string[] = [bold(`Next for ${next.agent}: ${next.summary}`)];
  const add = (title: string, body: string) => sections.push("", bold(title), body);
  if (next.resolvedDecisions.length > 0) {
    add(
      "Your decisions that came back",
      next.resolvedDecisions.map((decision) => renderDecisionBlock(decision)).join("\n\n"),
    );
  }
  if (next.drift.length > 0) add("Drift to clear", renderDriftList(next.drift));
  if (next.prs.length > 0) add("Pull requests needing you", renderPrs(next.prs));
  if (next.claimed.length > 0) add("Claimed by you", renderIssues(next.claimed));
  if (next.awaitingDecisions.length > 0)
    add("Still waiting for a decision", renderDecisions(next.awaitingDecisions));
  if (next.ready.length > 0) add("Ready to pick up", renderIssues(next.ready));
  return sections.join("\n");
}

function renderBody(detail: EntityDetail): string {
  const entity = detail.entity;
  if ("options" in entity) return renderDecisionBlock(entity);
  const header = `${bold(detail.summary.ref)} ${dim(detail.summary.kind)} ${statusColor(detail.summary.status)}\n${bold(detail.summary.title)}`;
  const lines = [header];
  if ("number" in entity) {
    lines.push(
      `${entity.repo}#${entity.number}  checks:${statusColor(entity.checks)}  review:${statusColor(entity.review)}  mergeable:${entity.mergeable}`,
      `${entity.headRef} -> ${entity.baseRef}  +${entity.additions} -${entity.deletions}  by ${entity.author}`,
      entity.url,
    );
  }
  if ("assignee" in entity && "labels" in entity && "priority" in entity) {
    lines.push(
      `${entity.priority} priority, ${entity.assignee === null ? "unassigned" : `assigned to ${entity.assignee}`}${
        entity.labels.length > 0 ? `, labels: ${entity.labels.join(", ")}` : ""
      }${entity.milestone === null ? "" : `, milestone ${entity.milestone}`}`,
    );
  }
  if ("rule" in entity) lines.push(dim(entity.rule), entity.suggestion);
  const body =
    "body" in entity && entity.body !== detail.summary.title
      ? entity.body
      : "description" in entity
        ? entity.description
        : "";
  if (body !== "") lines.push("", body);
  return lines.join("\n");
}

export function renderDetail(detail: EntityDetail): string {
  const sections = [renderBody(detail)];
  const add = (title: string, body: string) => sections.push("", bold(title), body);
  if (detail.links.length > 0) add("Links", renderLinks(detail.links));
  const openDrift = detail.drift.filter((drift) => drift.status === "open");
  if (openDrift.length > 0) add("Open drift", renderDriftList(openDrift));
  if (detail.updates.length > 0) add("Updates", renderUpdates(detail.updates));
  add("History", renderEvents(detail.history.slice(0, 15)));
  return sections.join("\n");
}

export { orNothing };

const STATE_LABEL: Readonly<Record<Line["state"], string>> = {
  proposed: "Proposed",
  working: "Working on",
  up_next: "Up next",
  tabled: "Tabled",
  done: "Done",
  dropped: "Dropped",
};

function lineRow(line: Line): string[] {
  const repos = line.repos.length === 0 ? dim("no repo") : line.repos.join(", ");
  if (line.state === "proposed") {
    const from = line.fromRef === null ? "" : dim(` from before (${line.fromRef})`);
    const advice =
      line.recommendation === null
        ? ""
        : dim(` ${line.proposedBy ?? "?"} says ${line.recommendation.replace("_", " ")}`);
    return [bold(line.ref), line.title, repos, `${advice}${from}`.trim()];
  }
  if (line.state === "tabled") {
    const back = line.lookAgainAt === null ? "" : dim(` look again ${line.lookAgainAt.slice(0, 10)}`);
    return [bold(line.ref), line.title, repos, `${line.tabledReason ?? ""}${back}`];
  }
  return [bold(line.ref), line.title, repos, line.headline ?? ""];
}

/** Every line in the developer's order, section by section; empty sections are left out except the first. */
export function renderHome(home: HomeView): string {
  const sections: [string, readonly Line[]][] = [
    [STATE_LABEL.working, home.working],
    [STATE_LABEL.up_next, home.upNext],
    [STATE_LABEL.proposed, home.proposed],
    [STATE_LABEL.tabled, home.tabled],
    ["Done lately", home.doneLately],
  ];
  const shown = sections.filter(([, lines], index) => index === 0 || lines.length > 0);
  return shown
    .map(
      ([title, lines]) =>
        `${bold(title)}\n${lines.length === 0 ? dim("  Nothing yet.") : table(lines.map(lineRow))}`,
    )
    .join("\n\n");
}

export function renderLines(lines: readonly Line[]): string {
  if (lines.length === 0) return dim("No lines.");
  return table(
    lines.map((line) => [bold(line.ref), STATE_LABEL[line.state], line.title, line.repos.join(", ")]),
  );
}

export function renderLine(detail: LineDetail): string {
  const { line } = detail;
  const out = [`${bold(line.ref)} ${line.title} ${dim(`(${STATE_LABEL[line.state]})`)}`];
  if (line.doneWhen !== "") out.push(`Done when: ${line.doneWhen}`);
  if (line.repos.length > 0) out.push(`Repos: ${line.repos.join(", ")}`);
  if (line.tabledReason !== null) out.push(`Tabled because: ${line.tabledReason}`);
  if (line.recommendationWhy !== null) out.push(`Why: ${line.recommendationWhy}`);
  if (detail.branchOf !== null) {
    const { branchOf } = detail;
    out.push(
      `Branch ${branchOf.address} of ${branchOf.line} ${branchOf.title}${branchOf.holdsUp === null ? "" : `; holds up its step ${branchOf.holdsUp.address}, ${branchOf.holdsUp.title}`}`,
    );
  }
  out.push("", bold("Plan"), renderPlanRows(detail));
  out.push("", bold("Issues"), detail.issues.length === 0 ? dim("  None.") : renderSummaries(detail.issues));
  return out.join("\n");
}

/** What a plan branch says beside its title: the line it became, what it holds up, or that it is done. */
function branchFacts(branch: PlanBranch): string {
  // Its line ended without being done: it holds nothing any more.
  const holds =
    branch.state === "ended"
      ? "ended"
      : branch.holdsUp === null
        ? "holds nothing up"
        : `holds up ${branch.holdsUp}`;
  if (branch.became !== null) {
    return `${branch.became.ref} ${STATE_LABEL[branch.became.state].toLowerCase()}, ${holds}`;
  }
  return branch.state === "done" ? `done, ${holds}` : holds;
}

/**
 * A plan as a tree, one row per step and per branch: its address, a step's status, its title, then its issues and what
 * it waits on, or what a branch holds up.
 */
export function renderPlanRows(detail: Pick<LineDetail, "steps" | "branches" | "work">): string {
  if (detail.steps.length === 0 && detail.branches.length === 0) return dim("  No plan yet.");
  const rows: string[] = [];
  const width = Math.max(
    4,
    ...detail.steps.map((step) => step.address.length),
    ...detail.branches.map((b) => b.address.length),
  );
  const titleWidth = Math.max(
    ...detail.steps.map((step) => step.title.length),
    ...detail.branches.map((b) => b.title.length),
  );
  const row = (address: string, status: string, title: string, facts: string) =>
    `  ${address.padEnd(width)}  ${status.padEnd(5)}  ${facts === "" ? title : `${title.padEnd(titleWidth)}  ${dim(facts)}`}`;
  const walk = (nodes: readonly PlanNode[]) => {
    for (const node of nodes) {
      const issues = detail.work.filter((item) => item.step === node.step.id).map((item) => item.ref);
      const waits = node.waitsOn.length === 0 ? [] : [`waits on ${node.waitsOn.join(", ")}`];
      rows.push(row(node.step.address, node.step.status, node.step.title, [...issues, ...waits].join("  ")));
      for (const fork of node.branches) {
        rows.push(row(fork.branch.address, "", fork.branch.title, branchFacts(fork.branch)));
        walk(fork.steps);
      }
    }
  };
  walk(planTree(detail.steps, detail.branches));
  return rows.join("\n");
}

/** A line's plan with a head saying where it stands: "L-2 Enclosure · step 2 of 4 · 2 branches open". */
export function renderPlan(detail: LineDetail): string {
  const path = detail.steps.filter((step) => step.branch === null);
  const current = currentStep(path);
  const open = detail.branches.filter((branch) => branch.state === "open").length;
  const head = [
    `${bold(detail.line.ref)} ${detail.line.title}`,
    ...(current === undefined ? [] : [`step ${current.position} of ${path.length}`]),
    ...(open === 0 ? [] : [`${open} branch${open === 1 ? "" : "es"} open`]),
  ];
  return [head.join(" · "), renderPlanRows(detail)].join("\n");
}

/** What the agent must hear, after its command's own output. */
export function renderNotices(notices: readonly Notice[]): string {
  return notices
    .map((notice) => `${notice.wakes ? yellow("notice") : dim("notice")} ${notice.body}`)
    .join("\n");
}

export function renderAgents(agents: readonly AgentView[]): string {
  if (agents.length === 0) return dim("No agents yet.");
  return table(
    agents.map((agent) => [
      bold(agent.name),
      agent.state === "stopped" || agent.state === "gone" ? yellow(agent.state) : agent.state,
      agent.repo ?? dim("no repo"),
      agent.lines.length === 0
        ? dim("no line")
        : agent.lines.map((claim) => `${claim.line} ${claim.role}`).join(", "),
      dim(`last ${when(agent.lastSeenAt)}`),
      agent.note ?? "",
    ]),
  );
}

export function renderTake(take: TakeResult): string {
  if (take.line === null) return take.message;
  return `${bold(take.line.ref)} ${take.line.title} ${dim(`(${take.role ?? ""})`)}\n${take.message}`;
}
