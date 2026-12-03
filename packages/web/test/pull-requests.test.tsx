import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { PrInput } from "@octotrack/core/contracts";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { App } from "../src/App.tsx";
import { PrPanel } from "../src/components/entity/PrPanel.tsx";
import { QueueEntryRow } from "../src/components/prs/QueueEntryRow.tsx";
import { RepoQueueSection } from "../src/components/prs/RepoQueueSection.tsx";
import { pr, queueEntry, repoQueue } from "../src/design/fixtures.ts";
import { navigate } from "../src/lib/router.ts";
import { contracts as c, renderApp, startTestServer, type TestServer } from "./harness.tsx";

/** Waits for an element to go away; see integration.test.tsx for why this is not expect(...).toBeNull(). */
async function gone(query: () => Element | null): Promise<void> {
  await waitFor(() => {
    if (query() !== null) throw new Error("Still on screen");
  });
}

const fixing = queueEntry({
  place: 1,
  line: "L-7",
  agent: "owl",
  pr: pr({
    ref: "PR-90",
    number: 90,
    title: "Split line ranks out of the store",
    url: "https://github.com/acme/app/pull/90",
    stateKind: "working",
    stateLabel: "Fixing conflict",
    stateDetail: "merging main in; the rank columns moved",
    stateBy: "owl",
    queuedAt: "2026-11-07T10:00:00.000Z",
    conflictFiles: ["src/store.ts"],
    conflictSince: "PR-86",
    mergeable: "conflicting",
  }),
});

const ready = queueEntry({
  place: 2,
  line: "L-12",
  agent: "fox",
  issues: ["OCT-41"],
  pr: pr({
    ref: "PR-88",
    number: 88,
    title: "Line peek shows each pull request's place",
    url: "https://github.com/acme/app/pull/88",
    stateKind: "ready",
    stateLabel: "Ready to merge",
    stateDetail: "up to date with main and green",
    stateBy: "fox",
    stateSha: "abc",
    queuedAt: "2026-11-07T10:00:00.000Z",
    behindBy: 0,
    additions: 120,
    deletions: 18,
  }),
});

const refused = queueEntry({
  ...ready,
  place: 3,
  pr: { ...ready.pr, ref: "PR-91", number: 91, title: "Queue notices on every CLI reply", behindBy: 3 },
  github: { merges: "no", reason: "The branch is behind main, and a branch rule requires it up to date" },
  refusalTold: { to: "fox", line: null, at: "2026-11-07T10:00:00.000Z" },
});

const rowProps = { merging: false, failed: null, onMerge: () => {}, onOpen: () => {} };

describe("QueueEntryRow", () => {
  test("an entry its agent says is ready: its words, its facts, and Merge beside Open in GitHub", () => {
    const onMerge = mock((_ref: string) => {});
    const view = render(<QueueEntryRow entry={ready} {...rowProps} onMerge={onMerge} />);
    const row = within(
      view.getByRole("article", { name: "Ready to merge: Line peek shows each pull request's place" }),
    );
    row.getByText("Ready to merge");
    row.getByText("2");
    row.getByText("L-12");
    row.getByText("fox");
    row.getByText("up to date with main and green");
    row.getByText("up to date");
    row.getByText("+120 −18");
    row.getByText("closes OCT-41");
    expect(row.getByRole("link", { name: "Open in GitHub" }).getAttribute("href")).toBe(
      "https://github.com/acme/app/pull/88",
    );
    fireEvent.click(row.getByRole("button", { name: "Merge" }));
    expect(onMerge).toHaveBeenCalledWith("PR-88");
    // Mergeable is the default: nothing is said of it.
    expect(row.queryByText(/won.t merge/)).toBeNull();
  });

  test("GitHub refusing one marked ready is said loudest, with GitHub's reason and who was told; Merge is off", () => {
    const view = render(<QueueEntryRow entry={refused} {...rowProps} />);
    view.getByText("GitHub won't merge it:");
    view.getByText(/The branch is behind main, and a branch rule requires it up to date\. fox was told\./);
    view.getByText("behind main by 3");
    expect(view.getByRole("button", { name: "Merge" }).hasAttribute("disabled")).toBe(true);
  });

  test("who was told of a refusal is what was recorded: an agent, a line's inbox, or nobody", () => {
    const inbox = render(
      <QueueEntryRow
        entry={{ ...refused, refusalTold: { to: null, line: "L-7", at: "2026-11-07T10:00:00.000Z" } }}
        {...rowProps}
      />,
    );
    inbox.getByText(/up to date\. It waits in L-7's inbox for whoever takes the line\./);
    inbox.unmount();
    const nobody = render(<QueueEntryRow entry={{ ...refused, refusalTold: null }} {...rowProps} />);
    nobody.getByText(/up to date\. No agent has been told\./);
  });

  test("an entry still being worked on: its own words for its state, the conflict and the merge that caused it, no Merge", () => {
    const view = render(<QueueEntryRow entry={fixing} {...rowProps} />);
    const row = within(
      view.getByRole("article", { name: "Fixing conflict: Split line ranks out of the store" }),
    );
    row.getByText("Fixing conflict");
    row.getByText("conflicts with main since PR-86 merged: src/store.ts");
    expect(row.queryByRole("button", { name: "Merge" })).toBeNull();
    expect(row.queryByRole("link", { name: "Open in GitHub" })).toBeNull();
  });

  test("overlaps with another entry, a push since its state was set, and GitHub's refusal of one not marked ready, as facts", () => {
    const entry = queueEntry({
      ...fixing,
      overlaps: [{ with: "PR-93", files: ["store.ts"] }],
      pushedSince: true,
      github: { merges: "no", reason: "It conflicts with main" },
    });
    const view = render(<QueueEntryRow entry={entry} {...rowProps} />);
    view.getByText("will conflict with PR-93 in store.ts");
    view.getByText("pushed to since");
    view.getByText("GitHub won't merge it: It conflicts with main");
  });

  test("while merging, Merge says so and cannot be pressed again; a merge that failed says why", () => {
    const busy = render(<QueueEntryRow entry={ready} {...rowProps} merging />);
    expect(busy.getByRole("button", { name: /Merging/ }).hasAttribute("disabled")).toBe(true);
    busy.unmount();
    const failed = render(
      <QueueEntryRow
        entry={ready}
        {...rowProps}
        failed="gh could not merge it: the base branch policy prohibits it"
      />,
    );
    failed.getByText("gh could not merge it: the base branch policy prohibits it");
  });

  test("pressing the row opens it in the panel", () => {
    const onOpen = mock((_ref: string) => {});
    const view = render(<QueueEntryRow entry={fixing} {...rowProps} onOpen={onOpen} />);
    fireEvent.click(view.getByText("Split line ranks out of the store"));
    expect(onOpen).toHaveBeenCalledWith("PR-90");
  });
});

describe("RepoQueueSection", () => {
  const sectionProps = { merging: null, failures: {}, onMerge: () => {}, onOpen: () => {} };

  test("the queue in order, then pull requests not queued, then those merged today", () => {
    const queue = repoQueue({
      github: "acme/octotrack",
      entries: [fixing, ready],
      open: [pr({ ref: "PR-95", number: 95, title: "Phone layout for the line panel", state: "draft" })],
      mergedToday: [
        pr({
          ref: "PR-86",
          number: 86,
          title: "Line inbox",
          state: "merged",
          mergedAt: "2026-11-07T11:42:00.000Z",
        }),
      ],
      willMerge: 1,
    });
    const view = render(<RepoQueueSection queue={queue} {...sectionProps} />);
    const section = within(view.getByRole("region", { name: "OCT" }));
    section.getByText("acme/octotrack");
    section.getByText("2 in the queue");
    section.getByText("1 said ready");
    section.getByText("1 merged today");
    expect(
      section
        .getAllByRole("article")
        .slice(0, 2)
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "Fixing conflict: Split line ranks out of the store",
      "Ready to merge: Line peek shows each pull request's place",
    ]);
    within(section.getByRole("region", { name: "Not queued" })).getByText("Phone layout for the line panel");
    within(section.getByRole("region", { name: "Merged today" })).getByText("Line inbox");
  });

  test("a held queue says who held it and why before anything else", () => {
    const queue = repoQueue({
      held: {
        by: "panel-widgets",
        at: "2026-11-07T10:06:00.000Z",
        why: "main's checks fail since PR-15 merged",
      },
      entries: [fixing],
    });
    const view = render(<RepoQueueSection queue={queue} {...sectionProps} />);
    const held = view.getByText(/^Held by panel-widgets/);
    view.getByText(/main's checks fail since PR-15 merged/);
    const first = view.getByRole("region", { name: "OCT" }).querySelector(".ui-callout");
    expect(first?.contains(held)).toBe(true);
  });

  test("red main and a failed after-merge command show on the queue", () => {
    const queue = repoQueue({
      main: {
        checks: "failing",
        sha: "m90",
        lastMerged: "PR-90",
        lastMergedAt: "2026-11-07T10:00:00.000Z",
        failingTold: { to: "owl", line: null, at: "2026-11-07T10:02:00.000Z" },
      },
      afterMergeRun: {
        pr: "PR-90",
        at: "2026-11-07T10:01:00.000Z",
        exitCode: 1,
        output: "deploy: no such host",
      },
    });
    const view = render(<RepoQueueSection queue={queue} {...sectionProps} />);
    view.getByText(/since PR-90 merged\. owl was told\. Holding the queue is its call\./);
    view.getByText(/exited with 1/);
    view.getByText(/deploy: no such host/);
  });

  test("main failing with nobody told says so", () => {
    const queue = repoQueue({
      main: {
        checks: "failing",
        sha: "m90",
        lastMerged: "PR-90",
        lastMergedAt: "2026-11-07T10:00:00.000Z",
        failingTold: null,
      },
    });
    const view = render(<RepoQueueSection queue={queue} {...sectionProps} />);
    view.getByText(/since PR-90 merged\. No agent has been told\./);
  });

  test("an empty queue says so, and how agents add to it", () => {
    const view = render(<RepoQueueSection queue={repoQueue()} {...sectionProps} />);
    view.getByText(/Nothing in the queue/);
    view.getByText(/octo queue add/);
  });
});

describe("PrPanel", () => {
  test("a queued one: its state and who set it, its place, GitHub's refusal, conflicts and overlaps", () => {
    const entry = queueEntry({ ...refused, overlaps: [{ with: "PR-93", files: ["store.ts"] }] });
    const view = render(
      <PrPanel
        pr={{ ...entry.pr, conflictFiles: ["src/store.ts"], conflictSince: "PR-86" }}
        entry={entry}
        queue={{ repo: "OCT", of: 5 }}
      />,
    );
    view.getByText("Ready to merge");
    view.getByText(/by fox/);
    view.getByText("up to date with main and green");
    view.getByText("3rd of 5 in OCT's queue");
    view.getByText("The branch is behind main, and a branch rule requires it up to date");
    view.getByText(/conflicts with main in src\/store\.ts, since PR-86 merged/);
    view.getByText("PR-93 in store.ts");
  });

  test("one not queued says so; one GitHub will merge says nothing of it", () => {
    const view = render(<PrPanel pr={pr({ ref: "PR-4" })} />);
    view.getByText("not queued");
    expect(view.queryByText(/won't merge/)).toBeNull();
  });
});

describe("the Pull requests page", () => {
  let server: TestServer;
  let merged: string[];
  let synced: (readonly string[] | undefined)[];
  const asDeveloper = { actor: "dev", channel: "dashboard" } as const;
  const github = { actor: "github", channel: "cli", system: true } as const;
  const report = (number: number, extra: Partial<PrInput> = {}): PrInput => ({
    repo: "acme/octotrack",
    number,
    title: `Pull request ${number}`,
    state: "open",
    checks: "passing",
    headSha: `sha${number}`,
    baseRef: "main",
    mergeState: "clean",
    ...extra,
  });

  beforeEach(() => {
    merged = [];
    synced = [];
    server = startTestServer({
      async mergePr(ref) {
        merged.push(ref);
        // As the server does after gh merges: it records what GitHub then says.
        server.tracker.call(
          c.prSync,
          { prs: [report(88, { title: "Line peek shows each place", state: "merged", mergeSha: "m88" })] },
          github,
        );
        return { ref, merged: true, message: "Merged with squash." };
      },
      async syncPrs(repos) {
        synced.push(repos);
        return { repos: repos?.length ?? 0, synced: 0, changed: [], errors: [] };
      },
    });
    server.tracker.call(
      c.projectCreate,
      { key: "OCT", name: "Octotrack", repo: "acme/octotrack" },
      asDeveloper,
    );
    server.tracker.call(
      c.prSync,
      {
        prs: [report(88, { title: "Line peek shows each place" }), report(90, { title: "Split line ranks" })],
        repos: ["acme/octotrack"],
      },
      github,
    );
    server.act(c.agentRegister, { repo: "OCT" }, "fox");
    server.act(c.prReadyToMerge, { ref: "acme/octotrack#88", why: "Up to date and green" }, "fox");
    server.act(c.queueAdd, { ref: "acme/octotrack#90" }, "owl");
    server.act(c.prState, { ref: "acme/octotrack#90", kind: "working", label: "Fixing conflict" }, "owl");
    navigate("/prs");
  });

  test("is in the bar beside Lines and For you, counting what is ready and GitHub will merge, and lists each repo's queue", async () => {
    const view = renderApp(<App />);
    const nav = within(view.getByRole("navigation", { name: "Main" }));
    await waitFor(() => nav.getByRole("link", { name: "Pull requests, 1 to merge" }));
    const section = within(await view.findByRole("region", { name: "OCT" }));
    expect(section.getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Ready to merge: Line peek shows each place",
      "Fixing conflict: Split line ranks",
    ]);
    section.getByText("Up to date and green");
  });

  test("Merge merges through the server, and the entry leaves for merged today", async () => {
    const view = renderApp(<App />);
    const section = within(await view.findByRole("region", { name: "OCT" }));
    fireEvent.click(await section.findByRole("button", { name: "Merge" }));
    await waitFor(() => expect(merged).toEqual(["PR-1"]));
    await gone(() => view.queryByRole("article", { name: "Ready to merge: Line peek shows each place" }));
    await waitFor(() =>
      within(view.getByRole("region", { name: "Merged today" })).getByText("Line peek shows each place"),
    );
  });

  test("coming back to the dashboard syncs the repos it shows, so a merge in GitHub shows at once", async () => {
    const view = renderApp(<App />);
    await view.findByRole("region", { name: "OCT" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(synced).toEqual([["acme/octotrack"]]));
  });

  test("an entry opens in the panel with its state and its place", async () => {
    const view = renderApp(<App />);
    const section = within(await view.findByRole("region", { name: "OCT" }));
    fireEvent.click(section.getByText("Split line ranks"));
    const panel = within(await view.findByRole("complementary", { name: "PR-2" }));
    await waitFor(() => panel.getByText("2nd of 2 in OCT's queue"));
    panel.getByText("Fixing conflict");
  });
});
