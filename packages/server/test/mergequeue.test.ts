import { describe, expect, test } from "bun:test";
import { type Caller, contracts as c, type PrInput, Tracker } from "@octotrack/core";
import type { FoundConflicts, OpenPr } from "../src/conflicts.ts";
import { createMergeQueue, type MergeQueueDeps } from "../src/mergequeue.ts";
import { openSqlite } from "../src/sqlite.ts";

const DEV: Caller = { actor: "dev", channel: "dashboard" };
const GITHUB: Caller = { actor: "github", channel: "cli", system: true };
const REPO = "acme/homepanel";
const MINUTE = 60_000;

function pr(number: number, extra: Partial<PrInput> = {}): PrInput {
  return {
    repo: REPO,
    number,
    title: `PR ${number}`,
    state: "open",
    checks: "passing",
    headSha: `sha${number}`,
    baseRef: "main",
    mergeState: "clean",
    ...extra,
  };
}

/** A repo with two queued pull requests, the first marked ready by owl, and a GitHub and git that answer as told. */
function world(checkout: string | null = null) {
  let clock = Date.parse("2026-12-03T09:00:00.000Z");
  const tracker = new Tracker(openSqlite(":memory:"), () => new Date(clock).toISOString());
  tracker.call(c.projectCreate, { key: "PANEL", name: "Panel", repo: REPO }, DEV);
  if (checkout !== null) tracker.call(c.repoCheckout, { repo: "PANEL", path: checkout }, DEV);
  const owl: Caller = { actor: "owl", channel: "cli" };
  const wren: Caller = { actor: "wren", channel: "cli" };
  tracker.call(c.agentRegister, { repo: "PANEL" }, owl);
  tracker.call(c.agentRegister, { repo: "PANEL" }, wren);
  tracker.call(c.prSync, { prs: [pr(90), pr(93)], repos: [REPO] }, GITHUB);
  tracker.call(c.prReadyToMerge, { ref: `${REPO}#90`, why: "Checks pass" }, owl);
  tracker.call(c.queueAdd, { ref: `${REPO}#93` }, wren);

  const asked: { repo: string; numbers: number[] }[] = [];
  const merges: { repo: string; number: number; method: string }[] = [];
  const ran: { argv: readonly string[]; cwd: string }[] = [];
  const checked: { checkout: string; base: string; prs: OpenPr[]; queued: string[] }[] = [];
  const answers = new Map<number, PrInput>();
  let mainChecks: { sha: string | null; checks: "none" | "pending" | "passing" | "failing" } = {
    sha: "m1",
    checks: "pending",
  };
  let mergeFails: string | null = null;
  let fetchFails: string | null = null;
  let found: FoundConflicts | null = null;
  /** While set, the after-merge command does not finish until it is released. */
  let holdRun: Promise<void> | null = null;
  const deps: MergeQueueDeps = {
    tracker,
    fetchPrs: async (repo, numbers) => {
      if (fetchFails !== null) throw new Error(fetchFails);
      asked.push({ repo, numbers: [...numbers] });
      return numbers.map((number) => answers.get(number) ?? pr(number));
    },
    merge: async (repo, number, method) => {
      if (mergeFails !== null) throw new Error(mergeFails);
      merges.push({ repo, number, method });
      answers.set(number, pr(number, { state: "merged", mergeSha: `m${number}` }));
    },
    branchChecks: async () => mainChecks,
    conflicts: async (dir, base, prs, queued) => {
      checked.push({ checkout: dir, base, prs: [...prs], queued: [...queued] });
      return found;
    },
    run: async (argv, cwd) => {
      ran.push({ argv, cwd });
      if (holdRun !== null) await holdRun;
      return { exitCode: 0, output: "deployed\n" };
    },
    now: () => clock,
  };
  const queue = createMergeQueue(deps);
  const show = () => {
    const [only] = tracker.call(c.queueShow, { repo: "PANEL" }, DEV);
    if (only === undefined) throw new Error("no queue");
    return only;
  };
  const heard = (caller: Caller) => tracker.execute(c.agentList.name, {}, caller).notices;
  return {
    tracker,
    queue,
    show,
    heard,
    owl,
    wren,
    asked,
    merges,
    ran,
    checked,
    answers,
    later(minutes: number) {
      clock += minutes * MINUTE;
    },
    setMain(next: typeof mainChecks) {
      mainChecks = next;
    },
    failMerges(message: string) {
      mergeFails = message;
    },
    find(next: FoundConflicts | null) {
      found = next;
    },
    failFetches(message: string | null) {
      fetchFails = message;
    },
    /** Holds the after-merge command until the returned function is called. */
    holdAfterMerge(): () => void {
      let release: () => void = () => {};
      holdRun = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        holdRun = null;
        release();
      };
    },
  };
}

describe("the quick poll of entries marked ready", () => {
  test("asks GitHub about only those, one small request each; a merge it sees takes the entry out", async () => {
    const w = world();
    await w.queue.poll();
    expect(w.asked).toEqual([{ repo: REPO, numbers: [90] }]);
    w.answers.set(90, pr(90, { state: "merged", mergeSha: "m90" }));
    await w.queue.poll();
    expect(w.show().entries.map((entry) => entry.pr.number)).toEqual([93]);
    expect(w.show().main.lastMerged).toBe("PR-1");
  });

  test("asks nothing while no entry is marked ready", async () => {
    const w = world();
    w.tracker.call(c.prReadyToMerge, { ref: `${REPO}#90`, ready: false }, w.owl);
    await w.queue.poll();
    expect(w.asked).toEqual([]);
  });

  test("GitHub refusing an entry marked ready is seen within a poll, and its agent told", async () => {
    const w = world();
    w.heard(w.owl);
    w.answers.set(90, pr(90, { mergeState: "blocked", review: "requested" }));
    await w.queue.poll();
    expect(w.show().entries[0]?.github).toEqual({ merges: "no", reason: "An approving review is required" });
    expect(w.heard(w.owl).some((notice) => notice.body.includes("GitHub won't merge"))).toBe(true);
  });
});

describe("the Merge button", () => {
  test("merges with the repo's method, then records the merge as GitHub reports it", async () => {
    const w = world();
    w.tracker.call(c.queueSet, { repo: "PANEL", mergeMethod: "rebase" }, w.owl);
    expect(await w.queue.merge("PR-1")).toEqual({
      ref: "PR-1",
      merged: true,
      message: "Merged with rebase.",
    });
    expect(w.merges).toEqual([{ repo: REPO, number: 90, method: "rebase" }]);
    expect(w.show().entries.map((entry) => entry.pr.number)).toEqual([93]);
    expect(w.show().mergedToday.map((merged) => merged.mergeSha)).toEqual(["m90"]);
  });

  test("is off while GitHub won't merge it: nothing is sent to GitHub", async () => {
    const w = world();
    w.tracker.call(c.prSync, { prs: [pr(90, { mergeState: "dirty" })] }, GITHUB);
    expect(await w.queue.merge("PR-1")).toEqual({
      ref: "PR-1",
      merged: false,
      message: "GitHub won't merge it: It conflicts with main",
    });
    expect(w.merges).toEqual([]);
  });

  test("a merge gh refuses is reported in gh's words, and nothing is recorded", async () => {
    const w = world();
    w.failMerges("Pull request is not mergeable: the base branch policy prohibits the merge");
    const result = await w.queue.merge(`${REPO}#90`);
    expect(result.merged).toBe(false);
    expect(result.message).toContain("base branch policy");
    expect(w.show().entries.map((entry) => entry.pr.number)).toEqual([90, 93]);
  });
});

describe("after a merge", () => {
  test("the rest are checked in the recorded checkout, against the new main, and what is found recorded", async () => {
    const w = world("/work/panel");
    w.find({
      mainSha: "m90",
      prs: [{ ref: "PR-2", conflicts: ["src/store.ts"], behindBy: 2 }],
      overlaps: [],
    });
    await w.queue.merge("PR-1");
    await w.queue.settled();
    expect(w.checked).toEqual([
      {
        checkout: "/work/panel",
        base: "main",
        prs: [{ ref: "PR-2", number: 93, headSha: "sha93" }],
        queued: ["PR-2"],
      },
    ]);
    const [entry] = w.show().entries;
    expect([entry?.pr.conflictFiles, entry?.pr.conflictSince, entry?.pr.behindBy]).toEqual([
      ["src/store.ts"],
      "PR-1",
      2,
    ]);
  });

  test("with no checkout recorded, nothing is run in git, and GitHub's flag stands", async () => {
    const w = world();
    await w.queue.merge("PR-1");
    await w.queue.settled();
    expect(w.checked).toEqual([]);
  });

  test("the after-merge command runs once, with no shell, in its folder, and how it went is kept", async () => {
    const w = world();
    w.tracker.call(
      c.queueSet,
      { repo: "PANEL", afterMerge: { argv: ["bun", "run", "deploy"], in: "/srv/panel" } },
      w.owl,
    );
    await w.queue.merge("PR-1");
    await w.queue.settled();
    expect(w.ran).toEqual([{ argv: ["bun", "run", "deploy"], cwd: "/srv/panel" }]);
    expect(w.show().afterMergeRun).toMatchObject({ pr: "PR-1", exitCode: 0, output: "deployed\n" });
  });

  test("main's checks are watched until they settle; red tells the agent whose pull request merged last", async () => {
    const w = world();
    await w.queue.merge("PR-1");
    await w.queue.settled();
    w.heard(w.owl);
    await w.queue.poll();
    expect(w.show().main.checks).toBe("pending");
    w.setMain({ sha: "m1", checks: "failing" });
    await w.queue.poll();
    expect(w.show().main.checks).toBe("failing");
    expect(w.heard(w.owl).some((notice) => notice.body.includes("main's checks fail"))).toBe(true);
    // Settled: it is no longer watched, so a later change is left for the next merge.
    w.setMain({ sha: "m2", checks: "passing" });
    await w.queue.poll();
    expect(w.show().main.checks).toBe("failing");
  });

  test("watching main ends at its deadline, settled or not", async () => {
    const w = world();
    await w.queue.merge("PR-1");
    await w.queue.settled();
    w.later(46);
    w.setMain({ sha: "m1", checks: "failing" });
    await w.queue.poll();
    expect(w.show().main.checks).toBe("none");
  });
});

describe("what the audit found in the merge queue", () => {
  test("Merge answers once GitHub has merged; the after-merge command runs on its own time", async () => {
    const w = world();
    w.tracker.call(
      c.queueSet,
      { repo: "PANEL", afterMerge: { argv: ["bun", "run", "deploy"], in: "/srv/panel" } },
      w.owl,
    );
    const release = w.holdAfterMerge();
    expect(await w.queue.merge("PR-1")).toMatchObject({ merged: true });
    expect(w.show().afterMergeRun).toBeNull();
    // The poll is not stuck behind it either.
    await w.queue.poll();
    release();
    await w.queue.settled();
    expect(w.show().afterMergeRun).toMatchObject({ pr: "PR-1", exitCode: 0 });
    expect(w.ran).toHaveLength(1);
  });

  test("a merge an agent reported is followed up by the next poll, once", async () => {
    const w = world("/work/panel");
    w.tracker.call(
      c.queueSet,
      { repo: "PANEL", afterMerge: { argv: ["bun", "run", "deploy"], in: "/srv/panel" } },
      w.owl,
    );
    w.tracker.call(c.prUpsert, { ...pr(90), state: "merged" }, w.owl);
    await w.queue.poll();
    await w.queue.settled();
    expect(w.ran).toHaveLength(1);
    expect(w.checked).toHaveLength(1);
    expect(w.show().owed.followUp).toBeNull();
    await w.queue.poll();
    await w.queue.settled();
    expect(w.ran).toHaveLength(1);
  });

  test("a check something asked for is run by the poll, and a push asks again", async () => {
    const w = world("/work/panel");
    w.find({ mainSha: "m", prs: [], overlaps: [] });
    // Queueing PR-2 asked for one.
    await w.queue.poll();
    await w.queue.settled();
    expect(w.checked).toHaveLength(1);
    expect(w.show().owed.check).toBeNull();
    await w.queue.poll();
    await w.queue.settled();
    expect(w.checked).toHaveLength(1);
    w.later(1);
    w.tracker.call(c.prSync, { prs: [pr(93, { headSha: "sha93b" })], repos: [REPO] }, GITHUB);
    await w.queue.poll();
    await w.queue.settled();
    expect(w.checked).toHaveLength(2);
  });

  test("at start every repo with a checkout is checked once", async () => {
    const w = world("/work/panel");
    w.find({ mainSha: "m", prs: [], overlaps: [] });
    w.queue.recheck();
    await w.queue.settled();
    expect(w.checked).toHaveLength(1);
  });

  test("a checkout whose git cannot check falls back to GitHub's flag, and says so", async () => {
    const w = world("/work/panel");
    w.find(null);
    await w.queue.merge("PR-1");
    await w.queue.settled();
    expect(w.show().conflictsFrom).toBe("github");
  });

  test("a merge GitHub made is reported as made, even if reading it back fails", async () => {
    const w = world();
    // Asked once GitHub has merged: reading the pull request back fails.
    w.failFetches("gh: network down");
    const result = await w.queue.merge("PR-1");
    expect(result.merged).toBe(true);
    expect(result.message).toContain("network down");
    expect(w.merges).toHaveLength(1);
  });
});
