import { describe, expect, test } from "bun:test";
import { contracts as c } from "../src/contracts.ts";
import { OctoError } from "../src/errors.ts";
import { DEVELOPER } from "../src/agents/state.ts";
import { harness } from "./helpers.ts";

/** Anything the developer or an agent wrote can be changed afterwards, and the log says who changed what, from what. */

function refusal(run: () => unknown): OctoError {
  try {
    run();
  } catch (error) {
    if (error instanceof OctoError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function withLine() {
  const h = harness();
  h.developer(c.projectCreate, { key: "PANEL", name: "Home panel", repo: "acme/homepanel" });
  h.developer(c.projectCreate, { key: "OCT", name: "Octotrack" });
  const line = h.developer(c.lineAdd, {
    title: "Speaker enclosre",
    doneWhen: "It holds the board.",
    repos: ["PANEL"],
    where: "working",
  });
  return { h, line: line.ref };
}

function lastEvent(h: ReturnType<typeof harness>, type: string) {
  return h.call(c.feedList, {}).events.find((event) => event.type === type);
}

describe("a line can be renamed and moved between repos", () => {
  test("renaming a line changes its title everywhere, and the log keeps the old one", () => {
    const { h, line } = withLine();
    const renamed = h.developer(c.lineUpdate, { ref: line, title: "Speaker enclosure" });
    expect(renamed.title).toBe("Speaker enclosure");
    expect(h.call(c.homeShow, {}).working.map((one) => one.title)).toEqual(["Speaker enclosure"]);
    const event = lastEvent(h, "line.updated");
    expect(event?.changes.title).toEqual({ from: "Speaker enclosre", to: "Speaker enclosure" });
    expect(event?.actor).toBe("dev");
  });

  test("an agent may rename a line too, as it may do anything else to the work", () => {
    const { h, line } = withLine();
    expect(h.call(c.lineUpdate, { ref: line, title: "Enclosure" }).title).toBe("Enclosure");
    expect(lastEvent(h, "line.updated")?.actor).toBe("agent-a");
  });

  test("a line's repos can be changed, but a line agents work on keeps at least one", () => {
    const { h, line } = withLine();
    expect(h.developer(c.lineUpdate, { ref: line, repos: ["PANEL", "OCT"] }).repos).toEqual(["PANEL", "OCT"]);
    expect(h.developer(c.lineUpdate, { ref: line, repos: ["OCT"] }).repos).toEqual(["OCT"]);
    expect(refusal(() => h.developer(c.lineUpdate, { ref: line, repos: [] })).code).toBe("invalid_input");
    expect(refusal(() => h.developer(c.lineUpdate, { ref: line, repos: ["NOPE"] })).code).toBe("not_found");
    // The developer's own line needs no repo.
    h.developer(c.lineOwn, { ref: line });
    expect(h.developer(c.lineUpdate, { ref: line, repos: [] }).repos).toEqual([]);
  });

  test("a change that changes nothing writes nothing to the log", () => {
    const { h, line } = withLine();
    const before = h.call(c.feedList, {}).events.length;
    h.developer(c.lineUpdate, { ref: line, title: "Speaker enclosre", repos: ["PANEL"] });
    expect(h.call(c.feedList, {}).events.length).toBe(before);
  });

  test("blank words are not a title, and nothing to change is said so", () => {
    const { h, line } = withLine();
    expect(refusal(() => h.developer(c.lineUpdate, { ref: line, title: " " })).code).toBe("invalid_input");
    expect(refusal(() => h.developer(c.lineUpdate, { ref: line })).code).toBe("invalid_input");
  });
});

describe("a task can be changed while it is open", () => {
  function withTask() {
    const { h, line } = withLine();
    h.developer(c.placeAdd, { name: "the bench" });
    const task = h.developer(c.taskFile, {
      title: "Measure the bord",
      line,
      place: "the bench",
      outcome: "The width in mm",
      fields: ["width"],
    });
    return { h, line, task: task.ref };
  }

  test("its title, words, place, what to report and its named outcomes", () => {
    const { h, task } = withTask();
    const changed = h.call(c.taskUpdate, {
      ref: task,
      title: "Measure the board",
      body: "With the calipers.",
      place: "the garage",
      outcome: "Width and height in mm",
      fields: ["width", "height"],
    });
    expect(changed.title).toBe("Measure the board");
    expect(changed.body).toBe("With the calipers.");
    expect(changed.place).toBe("the garage");
    expect(changed.outcome).toBe("Width and height in mm");
    expect(changed.fields).toEqual(["width", "height"]);
    expect(changed.assignee).toBe(DEVELOPER);
    // A place not on the list yet is added to it, as when filing.
    expect(h.call(c.placeList, {}).map((place) => place.name)).toEqual(["the bench", "the garage"]);
    expect(Object.keys(lastEvent(h, "issue.updated")?.changes ?? {}).sort()).toEqual([
      "body",
      "fields",
      "outcome",
      "place",
      "title",
    ]);
  });

  test("its place and what to report can be taken away", () => {
    const { h, task } = withTask();
    const changed = h.call(c.taskUpdate, { ref: task, place: null, outcome: null, fields: [] });
    expect([changed.place, changed.outcome, changed.fields]).toEqual([null, "", []]);
  });

  test("a closed task, or an issue that is not a task, is refused", () => {
    const { h, task, line } = withTask();
    const issue = h.developer(c.issueCreate, { project: "PANEL", title: "Model the base", line });
    expect(refusal(() => h.call(c.taskUpdate, { ref: issue.ref, place: "the bench" })).code).toBe(
      "invalid_input",
    );
    h.developer(c.taskDone, { ref: task, values: { width: "84" } });
    expect(refusal(() => h.call(c.taskUpdate, { ref: task, title: "Again" })).code).toBe("conflict");
  });
});

describe("a place can be renamed", () => {
  test("its open tasks move with it, and the log keeps the old name", () => {
    const h = harness();
    h.developer(c.projectCreate, { key: "PANEL", name: "Home panel", repo: "acme/homepanel" });
    const line = h.developer(c.lineAdd, {
      title: "One",
      doneWhen: "Done.",
      repos: ["PANEL"],
      where: "working",
    });
    h.developer(c.placeAdd, { name: "the bench" });
    h.developer(c.placeAdd, { name: "the Mac" });
    const task = h.developer(c.taskFile, { title: "Solder it", line: line.ref, place: "the bench" });
    const places = h.developer(c.placeRename, { name: "the Bench", to: "the workbench" });
    expect(places.map((place) => place.name)).toEqual(["the workbench", "the Mac"]);
    expect(h.call(c.entityShow, { ref: task.ref }).entity).toMatchObject({ place: "the workbench" });
    expect(lastEvent(h, "place.renamed")?.summary).toBe("the bench is called the workbench now");
  });

  test("a name another place has is refused; the same name in other letters is a rename", () => {
    const h = harness();
    h.developer(c.placeAdd, { name: "the bench" });
    h.developer(c.placeAdd, { name: "the Mac" });
    expect(refusal(() => h.developer(c.placeRename, { name: "the bench", to: "The mac" })).code).toBe(
      "conflict",
    );
    expect(refusal(() => h.developer(c.placeRename, { name: "the shed", to: "the barn" })).code).toBe(
      "not_found",
    );
    expect(h.developer(c.placeRename, { name: "the mac", to: "the Mac mini" }).map((p) => p.name)).toEqual([
      "the bench",
      "the Mac mini",
    ]);
    expect(h.developer(c.placeRename, { name: "the bench", to: "The Bench" }).map((p) => p.name)).toEqual([
      "The Bench",
      "the Mac mini",
    ]);
  });
});

describe("what the audit found in editing", () => {
  test("renaming the place the developer is at keeps them there, with its tasks", () => {
    const h = harness();
    h.developer(c.projectCreate, { key: "PANEL", name: "Home panel", repo: "acme/homepanel" });
    const line = h.developer(c.lineAdd, {
      title: "One",
      doneWhen: "Done.",
      repos: ["PANEL"],
      where: "working",
    });
    h.developer(c.placeAdd, { name: "the bench" });
    const task = h.developer(c.taskFile, {
      title: "Solder it",
      line: line.ref,
      place: "the bench",
      outcome: "Ok?",
    });
    h.developer(c.at, { place: "the bench" });
    h.developer(c.placeRename, { name: "the bench", to: "the workbench" });
    const at = h.developer(c.homeShow, {}).at;
    expect(at?.place).toBe("the workbench");
    expect(at?.tasks.map((one) => one.ref)).toEqual([task.ref]);
  });

  test("tasks a rename moves are changed like any other change: a new version, and the log says so", () => {
    const h = harness();
    h.developer(c.projectCreate, { key: "PANEL", name: "Home panel", repo: "acme/homepanel" });
    const line = h.developer(c.lineAdd, {
      title: "One",
      doneWhen: "Done.",
      repos: ["PANEL"],
      where: "working",
    });
    h.developer(c.placeAdd, { name: "the bench" });
    const open = h.developer(c.taskFile, { title: "Solder it", line: line.ref, place: "the bench" });
    const closed = h.developer(c.taskFile, { title: "Cut it", line: line.ref, place: "the bench" });
    h.developer(c.taskDone, { ref: closed.ref });
    h.developer(c.placeRename, { name: "the bench", to: "the workbench" });
    const moved = h.call(c.entityShow, { ref: open.ref }).entity;
    expect(moved).toMatchObject({ place: "the workbench", version: open.version + 1 });
    const event = h
      .call(c.feedList, {})
      .events.find((one) => one.type === "issue.updated" && one.ref === open.ref);
    expect(event?.changes.place).toEqual({ from: "the bench", to: "the workbench" });
    // A closed one keeps the place it was done at, as history.
    expect(h.call(c.entityShow, { ref: closed.ref }).entity).toMatchObject({ place: "the bench" });
    expect(lastEvent(h, "place.renamed")?.changes.name).toEqual({ from: "the bench", to: "the workbench" });
  });

  test("a change of repos alone is a new version, with the repos in the log", () => {
    const { h, line } = withLine();
    const before = h.call(c.lineShow, { ref: line }).line;
    const after = h.developer(c.lineUpdate, { ref: line, repos: ["PANEL", "OCT"] });
    expect(after.version).toBe(before.version + 1);
    expect(lastEvent(h, "line.updated")?.changes.repos).toEqual({ from: ["PANEL"], to: ["PANEL", "OCT"] });
  });

  test("a proposal that names no repo can be renamed, and saying again it has none changes nothing", () => {
    const h = harness();
    const proposed = h.call(c.linePropose, {
      title: "Garden shed",
      doneWhen: "It stands.",
      recommendation: "up_next",
      why: "Spring.",
    });
    expect(h.developer(c.lineUpdate, { ref: proposed.ref, title: "Garden shed roof" }).title).toBe(
      "Garden shed roof",
    );
    expect(h.developer(c.lineUpdate, { ref: proposed.ref, repos: [] }).repos).toEqual([]);
  });

  test("only a line agents are working on must keep a repo", () => {
    const { h, line } = withLine();
    h.developer(c.lineQueue, { ref: line });
    // Up next, it can lose its repo: started again with none, it is the developer's own.
    expect(h.developer(c.lineUpdate, { ref: line, repos: [] }).repos).toEqual([]);
  });

  test("a repo with open work on the line cannot be taken away until that work moves or closes", () => {
    const { h, line } = withLine();
    h.developer(c.lineUpdate, { ref: line, repos: ["PANEL", "OCT"] });
    const work = h.developer(c.issueCreate, { project: "OCT", title: "Wire it", line });
    // The developer's own tasks do not hold a repo.
    h.developer(c.taskFile, { title: "Measure", line });
    const refused = refusal(() => h.developer(c.lineUpdate, { ref: line, repos: ["PANEL"] }));
    expect([refused.code, refused.message]).toEqual([
      "conflict",
      `${work.ref} is still open on ${line} in OCT`,
    ]);
    h.developer(c.issueUpdate, { refs: [work.ref], status: "done" });
    expect(h.developer(c.lineUpdate, { ref: line, repos: ["PANEL"] }).repos).toEqual(["PANEL"]);
  });

  test("a line that is not there is not found, whatever was asked of it", () => {
    const h = harness();
    expect(refusal(() => h.developer(c.lineUpdate, { ref: "L-9" })).code).toBe("not_found");
  });

  test("a task change that changes nothing is said so", () => {
    const { h, line } = withLine();
    const task = h.developer(c.taskFile, { title: "Measure", line });
    expect(refusal(() => h.call(c.taskUpdate, { ref: task.ref })).code).toBe("invalid_input");
  });

  test("a proposal's recommendation, why and urgency can be changed while it waits", () => {
    const h = harness();
    h.developer(c.projectCreate, { key: "PANEL", name: "Home panel", repo: "acme/homepanel" });
    const proposed = h.call(c.linePropose, {
      title: "Fix the relay",
      doneWhen: "It clicks.",
      repos: ["PANEL"],
      recommendation: "up_next",
      why: "It can wait.",
    });
    const changed = h.call(c.lineUpdate, {
      ref: proposed.ref,
      recommendation: "start",
      why: "It is broken now.",
      urgent: "broken",
    });
    expect([changed.recommendation, changed.recommendationWhy, changed.urgentReason]).toEqual([
      "start",
      "It is broken now.",
      "broken",
    ]);
    expect(h.call(c.lineUpdate, { ref: proposed.ref, urgent: null }).urgentReason).toBeNull();
    h.developer(c.lineQueue, { ref: proposed.ref });
    expect(refusal(() => h.call(c.lineUpdate, { ref: proposed.ref, recommendation: "table" })).code).toBe(
      "conflict",
    );
  });
});

describe("a question can move to another line or issue", () => {
  const OPTIONS = [{ key: "a", label: "Yes", description: "Go ahead." }];
  test("moved to an issue, it goes to that issue's line; moved off every line, it stands alone", () => {
    const { h, line } = withLine();
    const other = h.developer(c.lineAdd, {
      title: "Two",
      doneWhen: "Done.",
      repos: ["OCT"],
      where: "working",
    });
    const issue = h.developer(c.issueCreate, { project: "OCT", title: "Wire it", line: other.ref });
    const asked = h.developer(c.decisionAsk, {
      title: "Which?",
      context: "Two ways.",
      options: OPTIONS,
      line,
    });
    const moved = h.developer(c.decisionUpdate, { ref: asked.ref, issue: issue.ref });
    expect([moved.line, moved.issue]).toEqual([other.ref, issue.ref]);
    const onLine = h.developer(c.decisionUpdate, { ref: asked.ref, line, issue: null });
    expect([onLine.line, onLine.issue]).toEqual([line, null]);
    expect(
      refusal(() => h.developer(c.decisionUpdate, { ref: asked.ref, line, issue: issue.ref })).code,
    ).toBe("invalid_input");
    const alone = h.developer(c.decisionUpdate, { ref: asked.ref, line: null });
    expect([alone.line, alone.issue]).toEqual([null, null]);
    expect(lastEvent(h, "decision.updated")?.changes.line).toEqual({ from: line, to: null });
  });
});

describe("a plan branch can fork from another step", () => {
  test("it moves with its steps, keeps what it holds up when that still fits, and never forks from itself", () => {
    const { h, line } = withLine();
    h.developer(c.planSet, { line, steps: ["Draw", "Cut", "Glue", "Paint"] });
    h.developer(c.planBranch, { line, from: "1", holdsUp: "4", title: "Order wood", steps: ["Pick", "Pay"] });
    const moved = h.developer(c.planBranchUpdate, { line, branch: "1a", from: "2" });
    expect(moved.map((branch) => [branch.address, branch.holdsUp])).toEqual([["2a", "4"]]);
    expect(refusal(() => h.developer(c.planBranchUpdate, { line, branch: "2a", from: "2a.1" })).code).toBe(
      "invalid_input",
    );
    expect(refusal(() => h.developer(c.planBranchUpdate, { line, branch: "2a", from: "4" })).code).toBe(
      "invalid_input",
    );
    const freed = h.developer(c.planBranchUpdate, { line, branch: "2a", from: "4", holdsUp: null });
    expect(freed.map((branch) => [branch.address, branch.holdsUp])).toEqual([["4a", null]]);
  });
});

describe("places can be put in order, and saved views renamed", () => {
  test("a place moves after another, or first", () => {
    const h = harness();
    for (const name of ["the bench", "the Mac", "the garden"]) h.developer(c.placeAdd, { name });
    const names = (places: readonly { name: string }[]) => places.map((place) => place.name);
    expect(names(h.developer(c.placeMove, { name: "the garden", after: "the bench" }))).toEqual([
      "the bench",
      "the garden",
      "the Mac",
    ]);
    expect(names(h.developer(c.placeMove, { name: "the mac", after: null }))).toEqual([
      "the Mac",
      "the bench",
      "the garden",
    ]);
    expect(refusal(() => h.developer(c.placeMove, { name: "the moon", after: null })).code).toBe("not_found");
  });

  test("a saved view takes a new name and keeps its filter", () => {
    const h = harness();
    h.developer(c.viewSave, { name: "mine", query: "assignee:dev" });
    h.developer(c.viewSave, { name: "open", query: "status:todo" });
    expect(h.developer(c.viewRename, { name: "mine", to: "my work" })).toMatchObject({
      name: "my work",
      query: "assignee:dev",
    });
    const names = h.developer(c.viewList, {}).map((view) => view.name);
    expect([names.includes("my work"), names.includes("mine")]).toEqual([true, false]);
    expect(refusal(() => h.developer(c.viewRename, { name: "my work", to: "open" })).code).toBe("conflict");
    expect(refusal(() => h.developer(c.viewRename, { name: "gone", to: "x" })).code).toBe("not_found");
  });
});
