import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import type { Contract } from "../src/contracts.ts";
import { contracts as c } from "../src/contracts.ts";
import { migrate } from "../src/db/migrations.ts";
import { OctoError } from "../src/errors.ts";
import type { Caller } from "../src/tracker.ts";
import { Tracker } from "../src/tracker.ts";
import { memoryDriver } from "./helpers.ts";

const MINUTE = 60_000;
const REPO = "acme/homepanel";

/**
 * One repo, PANEL, with two lines of work, each owned by an agent that holds an issue on it, and a third agent that
 * owns nothing. Each line's issue has an open pull request; a third pull request implements nothing.
 */
function world() {
  let now = "2026-12-03T09:00:00.000Z";
  const driver = memoryDriver();
  const tracker = new Tracker(driver, () => now);
  const dev: Caller = { actor: "dev", channel: "dashboard" };
  const server: Caller = { actor: "octotrack", channel: "cli", system: true };
  const github: Caller = { actor: "github", channel: "cli", system: true };
  const agent = (name: string): Caller => ({ actor: name, channel: "cli" });
  function as<I extends z.ZodType, O extends z.ZodType>(
    caller: Caller,
    contract: Contract<I, O>,
    input: z.input<I>,
  ) {
    return tracker.call(contract, input, caller);
  }
  const heard = (caller: Caller) => tracker.execute(c.agentList.name, {}, caller).notices;
  as(dev, c.projectCreate, { key: "PANEL", name: "Home panel", repo: REPO });
  const owl = agent("owl");
  const wren = agent("wren");
  const kite = agent("kite");
  for (const who of [owl, wren, kite]) as(who, c.agentRegister, { repo: "PANEL" });
  const line = (title: string) =>
    as(dev, c.lineAdd, { title, doneWhen: "Done.", repos: ["PANEL"], where: "working" });
  const store = line("Store rewrite");
  const rank = line("Rank columns");
  as(owl, c.lineTake, { ref: store.ref });
  as(wren, c.lineTake, { ref: rank.ref });
  const storeIssue = as(owl, c.issueCreate, { project: "PANEL", title: "Split the store", line: store.ref });
  const rankIssue = as(wren, c.issueCreate, { project: "PANEL", title: "Real ranks", line: rank.ref });
  as(owl, c.issueClaim, { refs: [storeIssue.ref] });
  as(wren, c.issueClaim, { refs: [rankIssue.ref] });
  const pr = (number: number, title: string, issues: string[], extra: Record<string, unknown> = {}) =>
    as(github, c.prSync, {
      prs: [
        {
          repo: REPO,
          number,
          title,
          state: "open",
          checks: "passing",
          headSha: `sha${number}`,
          mergeState: "clean",
          issues,
          ...extra,
        },
      ],
      repos: [REPO],
    });
  pr(90, "Split the store", [storeIssue.ref]);
  pr(93, "Real ranks", [rankIssue.ref]);
  pr(95, "Bump a dependency", []);
  const ref = (number: number) => {
    const found = as(dev, c.prList, { query: `repo:${REPO}` }).find((card) => card.pr.number === number);
    if (found === undefined) throw new Error(`no PR ${number}`);
    return found.pr.ref;
  };
  const queue = () => {
    const [only] = as(dev, c.queueShow, { repo: "PANEL" });
    if (only === undefined) throw new Error("no queue");
    return only;
  };
  const order = () => queue().entries.map((entry) => entry.pr.number);
  return {
    tracker,
    driver,
    dev,
    server,
    github,
    owl,
    wren,
    kite,
    as,
    heard,
    store,
    rank,
    storeIssue,
    rankIssue,
    pr,
    ref,
    queue,
    order,
    later(minutes: number) {
      now = new Date(Date.parse(now) + minutes * MINUTE).toISOString();
    },
  };
}

function refusal(run: () => unknown): OctoError {
  try {
    run();
  } catch (error) {
    if (error instanceof OctoError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("an agent queues its pull request", () => {
  test("pr ready sets the ready state and queues it at the back; the reply gives its place and what is ahead", () => {
    const w = world();
    w.as(w.wren, c.queueAdd, { ref: w.ref(93), why: "Ranks first, store after" });
    const said = w.as(w.owl, c.prReadyToMerge, {
      ref: `${REPO}#90`,
      why: "Checks pass; tried on the panel.",
    });
    expect(said.pr.stateKind).toBe("ready");
    expect(said.pr.stateLabel).toBe("Ready to merge");
    expect(said.pr.stateDetail).toBe("Checks pass; tried on the panel.");
    expect(said.pr.stateBy).toBe("owl");
    expect(said.pr.stateSha).toBe("sha90");
    expect([said.queue, said.place, said.of]).toEqual(["PANEL", 2, 2]);
    expect(said.ahead.map((entry) => [entry.ref, entry.line, entry.agent])).toEqual([
      [w.ref(93), w.rank.ref, "wren"],
    ]);
    expect(w.order()).toEqual([93, 90]);
    const entry = w.queue().entries[1];
    expect([entry?.place, entry?.line, entry?.agent, entry?.issues]).toEqual([
      2,
      w.store.ref,
      "owl",
      [w.storeIssue.ref],
    ]);
  });

  test("queue add is idempotent, a merged pull request cannot be queued, and queue out takes one out with a reason", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    expect(w.order()).toEqual([90]);
    w.pr(80, "Old", [], { state: "merged", mergedAt: "2026-12-01T00:00:00.000Z" });
    expect(refusal(() => w.as(w.owl, c.queueAdd, { ref: w.ref(80) })).code).toBe("conflict");
    w.as(w.owl, c.queueOut, { ref: w.ref(90), why: "Needs another pass" });
    expect(w.order()).toEqual([]);
    const history = w.as(w.dev, c.feedList, { query: `ref:${w.ref(90)}` }).events.map((event) => event.type);
    expect(history).toContain("queue.added");
    expect(history).toContain("queue.removed");
  });

  test("open pull requests not queued are listed after the queue", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    expect(w.queue().open.map((pr) => pr.number)).toEqual([93, 95]);
  });
});

describe("the agent sets the state, rich", () => {
  test("a kind, its own words and detail, who set it, when and at which commit; Octotrack never changes it", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    const set = w.as(w.owl, c.prState, {
      ref: w.ref(90),
      kind: "working",
      label: "Fixing conflict",
      detail: "merging main in; the rank columns moved",
    });
    expect([set.pr.stateKind, set.pr.stateLabel, set.pr.stateDetail, set.pr.stateBy]).toEqual([
      "working",
      "Fixing conflict",
      "merging main in; the rank columns moved",
      "owl",
    ]);
    // A push and a conflict from GitHub change the facts, never the state.
    w.pr(90, "Split the store", [w.storeIssue.ref], { headSha: "sha90b", mergeable: "conflicting" });
    const entry = w.queue().entries[0];
    expect([entry?.pr.stateKind, entry?.pr.stateLabel, entry?.pushedSince]).toEqual([
      "working",
      "Fixing conflict",
      true,
    ]);
    const types = w.as(w.dev, c.feedList, { query: `ref:${w.ref(90)}` }).events.map((event) => event.type);
    expect(types).toContain("pr.state_set");
  });

  test("a state with no label takes the kind's own words; ready false takes the state back but leaves it queued", () => {
    const w = world();
    const waiting = w.as(w.wren, c.prState, { ref: w.ref(93), kind: "waiting" });
    expect(waiting.pr.stateLabel).toBe("Waiting");
    // Any state but ready leaves the queue alone.
    expect(waiting.place).toBeNull();
    w.as(w.wren, c.prReadyToMerge, { ref: w.ref(93) });
    const back = w.as(w.wren, c.prReadyToMerge, { ref: w.ref(93), ready: false });
    expect([back.pr.stateKind, back.place]).toEqual([null, 1]);
  });

  test("said ready again, it keeps when it was first said and takes the new words", () => {
    const w = world();
    const first = w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90), why: "Checks pass." });
    w.later(60);
    const again = w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90), why: "Checks pass; tried it." });
    expect(again.pr.stateAt).toBe(first.pr.stateAt);
    expect(again.pr.stateDetail).toBe("Checks pass; tried it.");
  });
});

describe("agents order the queue among themselves", () => {
  test("any agent moves any entry, with a reason; the agents whose entries moved are told why, the mover is not", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    w.heard(w.owl);
    w.heard(w.wren);
    const moved = w.as(w.kite, c.queueMove, { ref: w.ref(93), first: true, why: "Both change store.ts" });
    expect([moved.place, moved.of]).toEqual([1, 2]);
    expect(w.order()).toEqual([93, 90]);
    const toWren = w.heard(w.wren).filter((notice) => notice.kind === "queue");
    const toOwl = w.heard(w.owl).filter((notice) => notice.kind === "queue");
    expect(toWren[0]?.body).toContain("Both change store.ts");
    expect(toWren[0]?.body).toContain("1st of 2");
    expect(toOwl[0]?.body).toContain("2nd of 2");
    expect(w.heard(w.kite).filter((notice) => notice.kind === "queue")).toEqual([]);
    w.as(w.owl, c.queueMove, { ref: w.ref(90), before: w.ref(93), why: "Mine is smaller" });
    expect(w.order()).toEqual([90, 93]);
    w.as(w.owl, c.queueMove, { ref: w.ref(90), after: w.ref(93), why: "Fine, yours first" });
    expect(w.order()).toEqual([93, 90]);
    const moves = w.as(w.dev, c.feedList, { query: "event:queue.moved" }).events;
    expect(moves.map((event) => event.summary.includes("Mine is smaller"))).toContain(true);
  });

  test("a move needs a reason and a place in the same queue", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    expect(refusal(() => w.as(w.owl, c.queueMove, { ref: w.ref(90), first: true, why: "  " })).code).toBe(
      "invalid_input",
    );
    expect(refusal(() => w.as(w.owl, c.queueMove, { ref: w.ref(90), after: w.ref(95), why: "x" })).code).toBe(
      "conflict",
    );
  });
});

describe("a merge is seen", () => {
  test("the entry leaves with its commit; its agent is told, and every other entry's agent its new place", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    w.heard(w.owl);
    w.heard(w.wren);
    const synced = w.as(w.github, c.prSync, {
      prs: [
        {
          repo: REPO,
          number: 90,
          title: "Split the store",
          state: "merged",
          mergedAt: "2026-12-03T09:05:00.000Z",
          mergeSha: "m90",
        },
      ],
      repos: [REPO],
    });
    expect(synced.merged).toEqual([w.ref(90)]);
    expect(w.order()).toEqual([93]);
    const queue = w.queue();
    expect(queue.main.lastMerged).toBe(w.ref(90));
    expect(queue.mergedToday.map((pr) => [pr.number, pr.mergeSha])).toEqual([[90, "m90"]]);
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("merged");
    expect(w.heard(w.wren).find((notice) => notice.kind === "queue")?.body).toContain("1st of 1");
  });

  test("closed without merging, it leaves the queue too, and its agent is told", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.heard(w.owl);
    w.pr(90, "Split the store", [w.storeIssue.ref], { state: "closed" });
    expect(w.order()).toEqual([]);
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("closed");
  });
});

describe("whether GitHub will merge it", () => {
  test("mergeable carries nothing; a refusal carries GitHub's reason; the count is ready entries GitHub will merge", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.as(w.wren, c.prReadyToMerge, { ref: w.ref(93) });
    w.as(w.kite, c.queueAdd, { ref: w.ref(95) });
    expect(w.queue().willMerge).toBe(2);
    w.pr(93, "Real ranks", [w.rankIssue.ref], { mergeState: "blocked", review: "requested" });
    w.pr(95, "Bump a dependency", [], { mergeState: "dirty" });
    const [first, second, third] = w.queue().entries;
    expect(first?.github).toEqual({ merges: "yes", reason: null });
    expect(second?.github).toEqual({ merges: "no", reason: "An approving review is required" });
    expect(third?.github).toEqual({ merges: "no", reason: "It conflicts with main" });
    expect(w.queue().willMerge).toBe(1);
  });

  test("each of GitHub's reasons, and not known yet rather than a guess", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    const reason = (extra: Record<string, unknown>) => {
      w.pr(90, "Split the store", [w.storeIssue.ref], extra);
      return w.queue().entries[0]?.github;
    };
    expect(reason({ mergeState: "blocked", review: "approved", checks: "failing" })).toEqual({
      merges: "no",
      reason: "Required checks fail or have not run",
    });
    expect(reason({ mergeState: "behind", checks: "passing" })).toEqual({
      merges: "no",
      reason: "The branch is behind main, and a branch rule requires it up to date",
    });
    expect(reason({ mergeState: "draft" })).toEqual({ merges: "no", reason: "It is still a draft" });
    expect(reason({ mergeState: "unknown" })).toEqual({
      merges: "unknown",
      reason: "GitHub is still working it out",
    });
    expect(reason({ mergeState: "unstable" })).toEqual({ merges: "yes", reason: null });
  });

  test("when GitHub stops allowing a merge of an entry marked ready, its agent is told", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.heard(w.owl);
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeState: "blocked", review: "requested" });
    const told = w.heard(w.owl).filter((notice) => notice.kind === "queue");
    expect(told.map((notice) => notice.body)).toEqual([expect.stringContaining("GitHub won't merge")]);
    expect(told[0]?.body).toContain("An approving review is required");
    // Said once, not on every sync that finds it the same.
    w.pr(90, "Split the store", [w.storeIssue.ref], {
      mergeState: "blocked",
      review: "requested",
      title: "x",
    });
    expect(w.heard(w.owl).filter((notice) => notice.kind === "queue")).toEqual([]);
  });
});

describe("who is told", () => {
  test("the agent that queued it; else whoever holds its issue; else its line's owner; else it waits as open work", () => {
    const w = world();
    // Queued by the developer: owl holds the issue, so owl hears it.
    w.as(w.dev, c.queueAdd, { ref: w.ref(90) });
    w.heard(w.owl);
    w.as(w.kite, c.queueOut, { ref: w.ref(90), why: "Not this week" });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("Not this week");
    // Queued by kite, which hears it, though wren holds the issue.
    w.as(w.kite, c.queueAdd, { ref: w.ref(93) });
    w.as(w.owl, c.queueOut, { ref: w.ref(93), why: "Wrong branch" });
    expect(w.heard(w.kite).find((notice) => notice.kind === "queue")?.body).toContain("Wrong branch");
    expect(w.heard(w.wren).filter((notice) => notice.kind === "queue")).toEqual([]);
    // Nobody holds the issue: the line's owner hears it.
    w.as(w.owl, c.issueRelease, { refs: [w.storeIssue.ref] });
    w.as(w.dev, c.queueAdd, { ref: w.ref(90) });
    w.as(w.kite, c.queueOut, { ref: w.ref(90), why: "Again" });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("Again");
  });

  test("whoever was told, and when, is in the entry's history", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.kite, c.queueOut, { ref: w.ref(90), why: "Not now" });
    const told = w.as(w.dev, c.feedList, { query: `ref:${w.ref(90)} event:queue.told` }).events;
    expect(told.map((event) => event.attrs.to)).toEqual(["owl"]);
  });
});

describe("conflicts and overlaps", () => {
  test("found by the server, recorded on the entry with the merge that caused them, and told to its agent", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    w.heard(w.owl);
    w.heard(w.wren);
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: w.ref(95),
      prs: [
        { ref: w.ref(90), conflicts: ["src/store.ts"], behindBy: 3 },
        { ref: w.ref(93), conflicts: [], behindBy: 3 },
      ],
      overlaps: [{ a: w.ref(90), b: w.ref(93), files: ["src/rank.ts"] }],
    });
    const [first, second] = w.queue().entries;
    expect([first?.pr.conflictFiles, first?.pr.conflictSince, first?.pr.behindBy]).toEqual([
      ["src/store.ts"],
      w.ref(95),
      3,
    ]);
    expect(first?.overlaps).toEqual([{ with: w.ref(93), files: ["src/rank.ts"] }]);
    expect(second?.overlaps).toEqual([{ with: w.ref(90), files: ["src/rank.ts"] }]);
    const toOwl = w.heard(w.owl).map((notice) => notice.body);
    expect(
      toOwl.some((body) => body.includes(`conflicts with main since ${w.ref(95)} merged: src/store.ts`)),
    ).toBe(true);
    expect(toOwl.some((body) => body.includes("will conflict in src/rank.ts"))).toBe(true);
    expect(w.heard(w.wren).some((notice) => notice.body.includes("will conflict in src/rank.ts"))).toBe(true);
    // The same facts again tell nobody anything new.
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [{ ref: w.ref(90), conflicts: ["src/store.ts"], behindBy: 3 }],
      overlaps: [{ a: w.ref(93), b: w.ref(90), files: ["src/rank.ts"] }],
    });
    expect(w.heard(w.owl).filter((notice) => notice.kind === "queue")).toEqual([]);
  });

  test("only the server reports facts", () => {
    const w = world();
    expect(
      refusal(() =>
        w.as(w.owl, c.queueFacts, { repo: "PANEL", source: "git", since: null, prs: [], overlaps: [] }),
      ).code,
    ).toBe("forbidden");
  });

  test("the conflict drift item gives way to the conflict fact", () => {
    const w = world();
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeable: "conflicting" });
    const drift = w.as(w.dev, c.driftList, {}).map((item) => item.rule);
    expect(drift).not.toContain("pr-conflicting");
  });
});

describe("the queue's own state belongs to the agents", () => {
  test("any agent holds it with a reason and resumes it; the developer sees who and why", () => {
    const w = world();
    w.as(w.kite, c.queueHold, { repo: "PANEL", why: "main is red since PR-15" });
    expect(w.queue().held).toEqual({
      by: "kite",
      at: "2026-12-03T09:00:00.000Z",
      why: "main is red since PR-15",
    });
    w.as(w.owl, c.queueResume, { repo: "PANEL" });
    expect(w.queue().held).toBeNull();
    const types = w
      .as(w.dev, c.feedList, { query: "event:queue.held,queue.resumed" })
      .events.map((e) => e.type);
    expect(types.sort()).toEqual(["queue.held", "queue.resumed"]);
  });

  test("settings: the merge method and an after-merge argument list run in a named folder", () => {
    const w = world();
    expect(w.queue().settings).toEqual({ mergeMethod: "squash", afterMerge: null });
    w.as(w.owl, c.queueSet, {
      repo: "PANEL",
      mergeMethod: "rebase",
      afterMerge: { argv: ["bun", "run", "deploy"], in: "/srv/panel" },
    });
    expect(w.queue().settings).toEqual({
      mergeMethod: "rebase",
      afterMerge: { argv: ["bun", "run", "deploy"], in: "/srv/panel" },
    });
    expect(
      refusal(() => w.as(w.owl, c.queueSet, { repo: "PANEL", afterMerge: { argv: [], in: "/srv" } })).code,
    ).toBe("invalid_input");
    expect(
      refusal(() => w.as(w.owl, c.queueSet, { repo: "PANEL", afterMerge: { argv: ["x"], in: "srv" } })).code,
    ).toBe("invalid_input");
    w.as(w.owl, c.queueSet, { repo: "PANEL", afterMerge: null });
    expect(w.queue().settings.afterMerge).toBeNull();
    expect(w.as(w.dev, c.feedList, { query: "event:queue.set" }).events.length).toBe(2);
  });

  test("an after-merge run is kept with its output, and a failure shows on the queue", () => {
    const w = world();
    w.as(w.server, c.queueAfterMerge, { repo: "PANEL", pr: w.ref(90), exitCode: 1, output: "deploy failed" });
    expect(w.queue().afterMergeRun).toEqual({
      pr: w.ref(90),
      at: "2026-12-03T09:00:00.000Z",
      exitCode: 1,
      output: "deploy failed",
    });
  });

  test("main red after a merge: shown on the queue, and the agent whose pull request merged last is told", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.pr(90, "Split the store", [w.storeIssue.ref], { state: "merged", mergeSha: "m90" });
    w.heard(w.owl);
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [],
      overlaps: [],
      main: { sha: "m90", checks: "failing" },
    });
    expect(w.queue().main.checks).toBe("failing");
    const told = w.heard(w.owl).find((notice) => notice.kind === "queue");
    expect(told?.body).toContain("main's checks fail");
    expect(told?.body).toContain("octo queue hold PANEL");
    expect(w.queue().main.failingTold).toMatchObject({ to: "owl" });
  });
});

describe("an older database", () => {
  test("a pull request said ready before the queue keeps it, as the ready state with its words", () => {
    const driver = memoryDriver();
    const tracker = new Tracker(driver, () => "2026-12-03T09:00:00.000Z");
    const dev: Caller = { actor: "dev", channel: "dashboard" };
    tracker.call(c.projectCreate, { key: "PANEL", name: "Home panel", repo: REPO }, dev);
    const pr = tracker.call(
      c.prUpsert,
      { repo: REPO, number: 7, title: "Old", state: "open", headSha: "s7" },
      { actor: "owl", channel: "cli" },
    );
    // Rebuild the row as the release before the queue left it.
    const fresh = memoryDriver();
    migrate(fresh, 28);
    fresh.exec("INSERT INTO counters (name, value) VALUES ('pr', 7)");
    fresh.run(
      `INSERT INTO prs (ref, repo, number, project, title, body, url, state, checks, review, mergeable, headRef, baseRef,
        headSha, author, additions, deletions, version, createdAt, updatedAt, readyBy, readyAt, readyWhy, readySha)
       VALUES (?, ?, 7, NULL, 'Old', '', '', 'open', 'none', 'none', 'unknown', '', '', 's7', 'owl', 0, 0, 1, ?, ?, 'owl', ?, 'Fits.', 's7')`,
      [pr.ref, REPO, pr.createdAt, pr.updatedAt, pr.createdAt],
    );
    migrate(fresh);
    const after = new Tracker(fresh, () => "2026-12-03T09:00:00.000Z");
    const [card] = after.call(c.prList, {}, dev);
    expect([
      card?.pr.stateKind,
      card?.pr.stateLabel,
      card?.pr.stateDetail,
      card?.pr.stateBy,
      card?.pr.stateSha,
    ]).toEqual(["ready", "Ready to merge", "Fits.", "owl", "s7"]);
  });

  test("open pull requests said ready before the queue join their repo's queue, in the order they were said ready; the developer's hear nothing", () => {
    const fresh = memoryDriver();
    migrate(fresh, 28);
    const at = "2026-12-01T09:00:00.000Z";
    fresh.run(
      `INSERT INTO projects (ref, name, description, status, repo, horizon, version, createdAt, updatedAt, createdBy)
       VALUES ('PANEL', 'Home panel', '', 'active', ?, 'now', 1, ?, ?, 'dev')`,
      [REPO, at, at],
    );
    fresh.exec("INSERT INTO counters (name, value) VALUES ('pr', 3)");
    const row = (ref: string, number: number, state: string, readyAt: string | null, by = "owl") =>
      fresh.run(
        `INSERT INTO prs (ref, repo, number, project, title, body, url, state, checks, review, mergeable, headRef,
          baseRef, headSha, author, additions, deletions, version, createdAt, updatedAt, readyBy, readyAt, readyWhy,
          readySha)
         VALUES (?, ?, ?, 'PANEL', ?, '', '', ?, 'none', 'none', 'unknown', '', '', 's', 'owl', 0, 0, 1, ?, ?, ?, ?,
          NULL, 's')`,
        [ref, REPO, number, `PR ${number}`, state, at, at, readyAt === null ? null : by, readyAt],
      );
    // The developer said this one ready: a queue entry of theirs has no agent to tell (dev is not an agent).
    row("PR-1", 1, "open", "2026-12-02T10:00:00.000Z", "dev");
    row("PR-2", 2, "open", "2026-12-02T09:00:00.000Z");
    row("PR-3", 3, "merged", "2026-12-02T08:00:00.000Z");
    migrate(fresh);
    const after = new Tracker(fresh, () => "2026-12-03T09:00:00.000Z");
    const [queue] = after.call(c.queueShow, { repo: "PANEL" }, { actor: "dev", channel: "dashboard" });
    expect(queue?.entries.map((entry) => [entry.pr.ref, entry.pr.queuedBy])).toEqual([
      ["PR-2", "owl"],
      ["PR-1", null],
    ]);
  });
});

describe("what the server still owes a queue", () => {
  test("a merge an agent reports is still followed up: owed until the server's facts name it", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.as(w.owl, c.prUpsert, { repo: REPO, number: 90, title: "Split the store", state: "merged" });
    expect(w.order()).toEqual([]);
    expect(w.queue().owed.followUp).toBe(w.ref(90));
    w.as(w.server, c.queueFacts, { repo: "PANEL", source: "git", since: w.ref(90), prs: [] });
    expect(w.queue().owed.followUp).toBeNull();
  });

  test("a queue add, a push or a merge asks for a fresh conflict check; only the check it asked for answers it", () => {
    const w = world();
    expect(w.queue().owed.check).toBeNull();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    const wanted = w.queue().owed.check;
    expect(wanted).not.toBeNull();
    // Facts from a check started before the ask, or main's checks alone, leave it owed.
    w.as(w.server, c.queueFacts, { repo: "PANEL", source: "git", since: null, prs: [], checked: "earlier" });
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [],
      main: { sha: "m", checks: "passing" },
    });
    expect(w.queue().owed.check).toBe(wanted);
    w.as(w.server, c.queueFacts, { repo: "PANEL", source: "git", since: null, prs: [], checked: wanted });
    expect(w.queue().owed.check).toBeNull();
    w.later(1);
    w.pr(93, "Real ranks", [w.rankIssue.ref], { headSha: "sha93b" });
    expect(w.queue().owed.check).not.toBeNull();
  });
});

describe("where conflicts come from", () => {
  test("a checkout whose git cannot check falls back to GitHub's flag: old facts go, and its agent hears GitHub's", () => {
    const w = world();
    w.as(w.dev, c.repoCheckout, { repo: "PANEL", path: "/src/panel" });
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [{ ref: w.ref(90), conflicts: ["src/store.ts"], behindBy: 1 }],
    });
    expect(w.queue().conflictsFrom).toBe("git");
    w.pr(93, "Real ranks", [w.rankIssue.ref], { mergeable: "conflicting", mergeState: "dirty" });
    w.heard(w.owl);
    w.heard(w.wren);
    // git could not run: the server says so with GitHub as the source.
    w.as(w.server, c.queueFacts, { repo: "PANEL", source: "github", since: null, prs: [] });
    const queue = w.queue();
    expect(queue.conflictsFrom).toBe("github");
    expect([queue.entries[0]?.pr.conflictFiles, queue.entries[0]?.pr.behindBy]).toEqual([[], null]);
    // Nobody hears that a conflict went away just because git could not look.
    expect(w.heard(w.owl).filter((notice) => notice.kind === "queue")).toEqual([]);
    // An open pull request GitHub flags, queued or not, is told from GitHub's flag now.
    expect(w.heard(w.wren).find((notice) => notice.kind === "queue")?.body).toContain(
      "conflicts with main, GitHub says",
    );
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeable: "conflicting", mergeState: "dirty" });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain(
      "conflicts with main, GitHub says",
    );
  });
});

describe("new facts are told", () => {
  test("an entry's checks starting to fail, and falling behind main", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.heard(w.owl);
    w.pr(90, "Split the store", [w.storeIssue.ref], { checks: "failing" });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("checks fail");
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: w.ref(95),
      prs: [{ ref: w.ref(90), conflicts: [], behindBy: 2 }],
    });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain("2 commits behind main");
    // The same again says nothing.
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [{ ref: w.ref(90), conflicts: [], behindBy: 2 }],
    });
    expect(w.heard(w.owl).filter((notice) => notice.kind === "queue")).toEqual([]);
  });

  test("a new reason GitHub gives for refusing is told too", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeState: "blocked", review: "requested" });
    w.heard(w.owl);
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeState: "dirty", review: "approved" });
    expect(w.heard(w.owl).find((notice) => notice.kind === "queue")?.body).toContain(
      "It conflicts with main",
    );
  });

  test("an overlap suggests the move that changes the order, ahead after behind", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    w.heard(w.wren);
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [],
      overlaps: [{ a: w.ref(93), b: w.ref(90), files: ["src/rank.ts"] }],
    });
    expect(w.heard(w.wren).find((notice) => notice.kind === "queue")?.body).toContain(
      `octo queue move ${w.ref(90)} --after ${w.ref(93)}`,
    );
  });

  test("entries with the same rank keep the queue's order, so a merge tells the one that moved up", () => {
    const w = world();
    w.as(w.owl, c.queueAdd, { ref: w.ref(90) });
    w.later(1);
    w.as(w.wren, c.queueAdd, { ref: w.ref(93) });
    w.driver.run("UPDATE prs SET queueRank = 1 WHERE queuedAt IS NOT NULL");
    expect(w.order()).toEqual([90, 93]);
    w.heard(w.wren);
    w.pr(90, "Split the store", [w.storeIssue.ref], { state: "merged" });
    expect(w.heard(w.wren).find((notice) => notice.kind === "queue")?.body).toContain("1st of 1");
  });
});

describe("what the dashboard says was told is what was told", () => {
  test("a refusal told to the entry's agent is recorded on the entry; one told to nobody is not", () => {
    const w = world();
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeState: "blocked", review: "requested" });
    expect(w.queue().entries[0]?.refusalTold).toMatchObject({ to: "owl", line: null });
    // The developer queues a pull request on no line: GitHub's refusal has nobody to go to.
    w.as(w.dev, c.prReadyToMerge, { ref: w.ref(95) });
    w.pr(95, "Bump a dependency", [], { mergeState: "dirty" });
    expect(w.queue().entries[1]?.refusalTold).toBeNull();
  });

  test("an agent that says ready a pull request GitHub refuses heard it in its reply; that counts", () => {
    const w = world();
    w.pr(90, "Split the store", [w.storeIssue.ref], { mergeState: "dirty" });
    w.as(w.owl, c.prReadyToMerge, { ref: w.ref(90) });
    expect(w.queue().entries[0]?.refusalTold).toMatchObject({ to: "owl" });
  });

  test("main failing records whom it was told to, or nobody", () => {
    const w = world();
    w.as(w.dev, c.prReadyToMerge, { ref: w.ref(95) });
    w.pr(95, "Bump a dependency", [], { state: "merged" });
    w.as(w.server, c.queueFacts, {
      repo: "PANEL",
      source: "git",
      since: null,
      prs: [],
      main: { sha: "m", checks: "failing" },
    });
    expect(w.queue().main.failingTold).toBeNull();
  });
});
