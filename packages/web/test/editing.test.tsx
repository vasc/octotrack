import { beforeEach, describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { App } from "../src/App.tsx";
import { StepIn } from "../src/components/home/StepIn.tsx";
import { IssueEditSheet, type IssueEdit } from "../src/components/entity/IssueEditSheet.tsx";
import { LineEditSheet, type LineEdit } from "../src/components/lines/LineEditSheet.tsx";
import { issue, line } from "../src/design/fixtures.ts";
import { navigate } from "../src/lib/router.ts";
import { contracts as c, renderApp, startTestServer, type TestServer } from "./harness.tsx";

const sheetProps = {
  repos: ["PANEL", "OCT"],
  repoNames: { PANEL: "Home panel", OCT: "Octotrack" },
  busy: false,
  failed: null,
  onCancel: () => {},
};

describe("LineEditSheet", () => {
  test("opens on the line as it is, and saves only what changed", () => {
    const onSave = mock((_edit: LineEdit) => {});
    const view = render(<LineEditSheet line={line({ repos: ["PANEL"] })} {...sheetProps} onSave={onSave} />);
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    const title = sheet.getByLabelText("Title");
    expect(title).toHaveProperty("value", "Speaker enclosure");
    expect(sheet.getByRole("checkbox", { name: "Home panel PANEL" })).toHaveProperty("checked", true);
    expect(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(title, { target: { value: "Speaker enclosure v2" } });
    fireEvent.click(sheet.getByRole("checkbox", { name: "Octotrack OCT" }));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ title: "Speaker enclosure v2", repos: ["PANEL", "OCT"] });
  });

  test("a blank title, a blank done when, or no repo on a line agents work on cannot be saved, and it says why", () => {
    const view = render(
      <LineEditSheet line={line({ repos: ["PANEL"] })} {...sheetProps} onSave={() => {}} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: " " } });
    fireEvent.click(sheet.getByRole("checkbox", { name: "Home panel PANEL" }));
    expect(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    sheet.getByText("Still needs: a title, and a repo.");
    // Only the developer's own line may need no code.
    expect(sheet.queryByRole("checkbox", { name: "None, it needs no code" })).toBeNull();
  });

  test("the developer's own line may name no repo", () => {
    const onSave = mock((_edit: LineEdit) => {});
    const view = render(
      <LineEditSheet line={line({ repos: ["PANEL"], ownedBy: "dev" })} {...sheetProps} onSave={onSave} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    fireEvent.click(sheet.getByRole("checkbox", { name: "None, it needs no code" }));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ repos: [] });
  });

  test("while saving it says so, and a failure is shown with the words kept", () => {
    const view = render(
      <LineEditSheet line={line()} {...sheetProps} busy failed="OCT is not a repo here" onSave={() => {}} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    sheet.getByRole("button", { name: "Saving…" });
    sheet.getByText(/OCT is not a repo here/);
  });
});

describe("StepIn", () => {
  test("Edit comes last when the line's page offers it, and nowhere else", () => {
    const onEdit = mock(() => {});
    const props = { line: line(), reason: "No agent took it.", onOwn: () => {}, onTable: () => {} };
    const bare = render(<StepIn {...props} />);
    expect(bare.queryByRole("button", { name: "Edit" })).toBeNull();
    bare.unmount();
    const view = render(<StepIn {...props} onEdit={onEdit} />);
    const names = view.getAllByRole("button").map((button) => button.textContent);
    expect(names.at(-1)).toBe("Edit");
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

let server: TestServer;
const asDeveloper = { actor: "dev", channel: "dashboard" } as const;

beforeEach(() => {
  server = startTestServer();
});

describe("editing a line from its page", () => {
  test("Edit renames it, changes its done when and its repos, and the page shows them", async () => {
    server.act(c.projectCreate, { key: "MEALS", name: "Meals" });
    server.act(c.projectCreate, { key: "OCT", name: "Octotrack" });
    server.tracker.call(
      c.lineAdd,
      { title: "One plan, one mael", doneWhen: "It scrolls.", repos: ["MEALS"], where: "working" },
      asDeveloper,
    );
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("heading", { name: "One plan, one mael", level: 1 });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "One plan, one meal" } });
    fireEvent.change(sheet.getByLabelText("Done when"), {
      target: { value: "The plan scrolls as one list." },
    });
    fireEvent.click(await sheet.findByRole("checkbox", { name: "Octotrack OCT" }));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await view.findByRole("heading", { name: "One plan, one meal", level: 1 });
    await view.findByText("The plan scrolls as one list.");
    // Not expect(...).toBeNull() inside waitFor: see gone in integration.test.tsx.
    await waitFor(() => {
      if (view.queryByRole("dialog", { name: "Edit the line" }) !== null) throw new Error("Still open");
    });
    const saved = server.tracker.call(c.lineShow, { ref: "L-1" }, asDeveloper).line;
    expect([saved.title, saved.doneWhen, saved.repos]).toEqual([
      "One plan, one meal",
      "The plan scrolls as one list.",
      ["MEALS", "OCT"],
    ]);
    expect(server.calls).toContain("line.update");
    expect(server.calls).toContain("line.done_when");
  });

  test("a line that needs a Step in can still be edited", async () => {
    server.act(c.projectCreate, { key: "OCT", name: "Octotrack" });
    server.tracker.call(
      c.lineAdd,
      { title: "Nobody's lin", doneWhen: "Done.", repos: ["OCT"], where: "working" },
      asDeveloper,
    );
    server.later(1);
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("group", { name: "Step in on Nobody's lin" });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Nobody's line" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await view.findByRole("heading", { name: "Nobody's line", level: 1 });
  });
});

describe("IssueEditSheet", () => {
  test("an issue: its title and details, saving only what changed", () => {
    const onSave = mock((_edit: IssueEdit) => {});
    const view = render(
      <IssueEditSheet
        issue={issue({ title: "Split the stor", body: "Two files." })}
        busy={false}
        failed={null}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit OCT-1" }));
    expect(sheet.queryByLabelText("Where it is done")).toBeNull();
    expect(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Split the store" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ title: "Split the store" });
  });

  test("an open task: also where it is done, what to send back and its named outcomes; blank takes them away", () => {
    const onSave = mock((_edit: IssueEdit) => {});
    const task = issue({ assignee: "dev", place: "the bench", outcome: "In mm", fields: ["Width"] });
    const view = render(
      <IssueEditSheet issue={task} busy={false} failed={null} onSave={onSave} onCancel={() => {}} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit OCT-1" }));
    fireEvent.change(sheet.getByLabelText("Where it is done"), { target: { value: "" } });
    fireEvent.change(sheet.getByLabelText("What to send back"), { target: { value: "" } });
    fireEvent.change(sheet.getByLabelText("Named outcomes, one per line"), {
      target: { value: "Width\nHeight" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ place: null, outcome: null, fields: ["Width", "Height"] });
  });

  test("a blank title cannot be saved", () => {
    const view = render(
      <IssueEditSheet issue={issue()} busy={false} failed={null} onSave={() => {}} onCancel={() => {}} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit OCT-1" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "" } });
    expect(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    sheet.getByText("Still needs: a title.");
  });
});

describe("editing an issue or a task from its panel", () => {
  function seed() {
    server.act(c.projectCreate, { key: "MEALS", name: "Meals" });
    server.tracker.call(
      c.lineAdd,
      { title: "One plan", doneWhen: "It scrolls.", repos: ["MEALS"], where: "working" },
      asDeveloper,
    );
    server.act(c.agentRegister, { repo: "MEALS" }, "meals.1");
    server.act(c.lineTake, { ref: "L-1" }, "meals.1");
    server.act(c.issueCreate, { project: "MEALS", title: "Mock it uo", line: "L-1" }, "meals.1");
    server.act(c.placeAdd, { name: "the bench" }, "meals.1");
    server.act(
      c.taskFile,
      { title: "Try it on the phone", place: "the bench", outcome: "Does it read?" },
      "meals.1",
    );
  }

  test("an issue's title changes, through issue.update", async () => {
    seed();
    navigate("/lines/L-1?ref=MEALS-1");
    const view = renderApp(<App />);
    fireEvent.click(await view.findByRole("button", { name: "Edit MEALS-1" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit MEALS-1" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Mock it up" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await view.findByRole("heading", { name: "Mock it up" });
    expect(server.calls).toContain("issue.update");
  });

  test("a task's place changes, through task.update", async () => {
    seed();
    navigate("/lines/L-1?ref=MEALS-2");
    const view = renderApp(<App />);
    fireEvent.click(await view.findByRole("button", { name: "Edit MEALS-2" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit MEALS-2" }));
    fireEvent.change(sheet.getByLabelText("Where it is done"), { target: { value: "the desk" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.tracker.call(c.entityShow, { ref: "MEALS-2" }, asDeveloper).entity).toMatchObject({
        place: "the desk",
      }),
    );
    expect(server.calls).toContain("task.update");
  });
});

describe("what the audit found in the edit sheets", () => {
  test("a change made to the line while the sheet is open is not undone by saving the title", () => {
    const onSave = mock((_edit: LineEdit) => {});
    const props = { ...sheetProps, onSave };
    const view = render(<LineEditSheet line={line({ repos: ["PANEL"] })} {...props} />);
    // Meanwhile an agent adds a repo and the done when changes.
    view.rerender(
      <LineEditSheet line={line({ repos: ["PANEL", "OCT"], doneWhen: "It holds two boards." })} {...props} />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Speaker enclosure v2" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ title: "Speaker enclosure v2" });
  });

  test("a proposal that names no repo can be renamed, and may keep naming none", () => {
    const onSave = mock((_edit: LineEdit) => {});
    const proposal = line({ state: "proposed", repos: [], ownedBy: null });
    const view = render(<LineEditSheet line={proposal} {...sheetProps} onSave={onSave} />);
    const sheet = within(view.getByRole("dialog", { name: "Edit the line" }));
    expect(sheet.getByRole("checkbox", { name: "None, it needs no code" })).toHaveProperty("checked", true);
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Garden shed" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ title: "Garden shed" });
  });

  test("the repos loading, or not loading, is said in the sheet", () => {
    const view = render(
      <LineEditSheet
        line={line()}
        {...sheetProps}
        onSave={() => {}}
        reposStatus={<p>Loading the repos</p>}
      />,
    );
    within(view.getByRole("dialog", { name: "Edit the line" })).getByText("Loading the repos");
  });

  test("a change an agent made to a task while its sheet is open is not undone, and a place in other letters is no change", () => {
    const onSave = mock((_edit: IssueEdit) => {});
    const props = { busy: false, failed: null, onSave, onCancel: () => {} };
    const task = issue({ assignee: "dev", place: "the bench", outcome: "In mm", fields: ["Width"] });
    const view = render(<IssueEditSheet issue={task} {...props} />);
    view.rerender(
      <IssueEditSheet
        issue={{ ...task, outcome: "In mm, both sides", fields: ["Left", "Right"] }}
        {...props}
      />,
    );
    const sheet = within(view.getByRole("dialog", { name: "Edit OCT-1" }));
    fireEvent.change(sheet.getByLabelText("Where it is done"), { target: { value: "The Bench" } });
    expect(sheet.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "Measure it twice" } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({ title: "Measure it twice" });
  });
});

describe("saving a line's edits against the tracker", () => {
  function seed() {
    server.act(c.projectCreate, { key: "MEALS", name: "Meals" });
    server.act(c.projectCreate, { key: "OCT", name: "Octotrack" });
    server.tracker.call(
      c.lineAdd,
      { title: "One plan", doneWhen: "It scrolls.", repos: ["MEALS"], where: "working" },
      asDeveloper,
    );
    server.tracker.call(
      c.lineAdd,
      { title: "Two plans", doneWhen: "Both scroll.", repos: ["MEALS"], where: "working" },
      asDeveloper,
    );
  }

  test("when the title saves and the done when does not, it says which saved", async () => {
    server = startTestServer({ refuse: (op) => (op === "line.done_when" ? "The line moved on" : null) });
    seed();
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("heading", { name: "One plan", level: 1 });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Title"), { target: { value: "One meal plan" } });
    fireEvent.change(sheet.getByLabelText("Done when"), { target: { value: "It scrolls as one." } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await sheet.findByText("The title saved; done when not saved: The line moved on");
    expect(server.tracker.call(c.lineShow, { ref: "L-1" }, asDeveloper).line.title).toBe("One meal plan");
  });

  test("only the done when changed goes through line.done_when alone", async () => {
    seed();
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("heading", { name: "One plan", level: 1 });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit the line" }));
    fireEvent.change(sheet.getByLabelText("Done when"), { target: { value: "It scrolls as one." } });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await view.findByText("It scrolls as one.");
    expect([server.calls.includes("line.done_when"), server.calls.includes("line.update")]).toEqual([
      true,
      false,
    ]);
  });

  test("repos that cannot load are said, with Try again", async () => {
    server = startTestServer({ refuse: (op) => (op === "project.list" ? "The tracker is busy" : null) });
    seed();
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("heading", { name: "One plan", level: 1 });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit the line" }));
    await sheet.findByText("Could not load the repos.");
    sheet.getByRole("button", { name: "Try again" });
  });

  test("going to another line closes the sheet: nothing typed for one line is saved on the other", async () => {
    seed();
    navigate("/lines/L-1");
    const view = renderApp(<App />);
    await view.findByRole("heading", { name: "One plan", level: 1 });
    fireEvent.click(view.getByRole("button", { name: "Edit" }));
    await view.findByRole("dialog", { name: "Edit the line" });
    act(() => navigate("/lines/L-2"));
    await view.findByRole("heading", { name: "Two plans", level: 1 });
    expect(view.queryByRole("dialog", { name: "Edit the line" })).toBeNull();
  });
});

describe("a task's outcome and named outcomes change from its panel", () => {
  test("through task.update", async () => {
    server.act(c.projectCreate, { key: "MEALS", name: "Meals" });
    server.tracker.call(
      c.lineAdd,
      { title: "One plan", doneWhen: "It scrolls.", repos: ["MEALS"], where: "working" },
      asDeveloper,
    );
    server.act(c.agentRegister, { repo: "MEALS" }, "meals.1");
    server.act(c.lineTake, { ref: "L-1" }, "meals.1");
    server.act(c.taskFile, { title: "Weigh it", outcome: "Grams", fields: ["Grams"] }, "meals.1");
    navigate("/lines/L-1?ref=MEALS-1");
    const view = renderApp(<App />);
    fireEvent.click(await view.findByRole("button", { name: "Edit MEALS-1" }));
    const sheet = within(await view.findByRole("dialog", { name: "Edit MEALS-1" }));
    fireEvent.change(sheet.getByLabelText("What to send back"), { target: { value: "Grams, with the lid" } });
    fireEvent.change(sheet.getByLabelText("Named outcomes, one per line"), {
      target: { value: "Grams\nLid" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.tracker.call(c.entityShow, { ref: "MEALS-1" }, asDeveloper).entity).toMatchObject({
        outcome: "Grams, with the lid",
        fields: ["Grams", "Lid"],
      }),
    );
  });
});
