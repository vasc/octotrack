import { childEnv } from "./env.ts";
import { runProcess } from "./spawn.ts";

/**
 * Exact conflicts for a repo's merge queue (D20), found with `git merge-tree` in the checkout of the repo recorded on
 * this machine: Octotrack keeps no clone of its own. The check fetches objects only. It adds no branch, moves none, and
 * never touches the working tree: what it fetches it names by ref with no destination, and what it builds, a merge of
 * one pull request onto main to test the next against, is a commit no ref points to.
 */

export type Git = (
  args: readonly string[],
  cwd: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** A fetch of a busy repo's pull requests takes seconds; past this it is stuck. */
const GIT_DEADLINE_MS = 120_000;
/** `git merge-tree --write-tree` came in 2.38. */
const MERGE_TREE_SINCE: readonly [number, number] = [2, 38];
/** Names the commit it builds, which no ref points to and nobody sees. */
const BUILDER = ["-c", "user.name=Octotrack", "-c", "user.email=octotrack@localhost"];

export function gitRunner(): Git {
  return async (args, cwd) => {
    const ran = await runProcess(["git", ...args], {
      cwd,
      env: childEnv({ GIT_TERMINAL_PROMPT: "0" }),
      deadlineMs: GIT_DEADLINE_MS,
    });
    return { code: ran.code, stdout: ran.stdout, stderr: ran.stderr };
  };
}

export interface FoundConflicts {
  mainSha: string;
  prs: { ref: string; conflicts: string[]; behindBy: number }[];
  overlaps: { a: string; b: string; files: string[] }[];
}

export interface OpenPr {
  ref: string;
  number: number;
  headSha: string;
}

async function gitVersionOk(git: Git, cwd: string): Promise<boolean> {
  const ran = await git(["version"], cwd);
  const match = /(\d+)\.(\d+)/.exec(ran.stdout);
  if (ran.code !== 0 || match === null) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MERGE_TREE_SINCE[0] || (major === MERGE_TREE_SINCE[0] && minor >= MERGE_TREE_SINCE[1]);
}

/** The files a merge of `theirs` into `ours` conflicts in, or null when git could not tell. */
async function conflictsBetween(
  git: Git,
  cwd: string,
  ours: string,
  theirs: string,
): Promise<{ tree: string; files: string[] } | null> {
  const ran = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs], cwd);
  if (ran.code !== 0 && ran.code !== 1) return null;
  const [tree = "", ...files] = ran.stdout.split("\n").filter((line) => line !== "");
  return { tree, files: ran.code === 0 ? [] : [...new Set(files)].sort() };
}

/**
 * Checks every open pull request against the newest main, and each queued pair against each other: the second merged
 * onto main after the first. Null when there is no git that can, so GitHub's mergeable flag stands in, without files.
 * A pull request whose head could not be fetched is left out rather than guessed.
 */
export async function findConflicts(
  git: Git,
  checkout: string,
  base: string,
  prs: readonly OpenPr[],
  queued: readonly string[],
): Promise<FoundConflicts | null> {
  if (!(await gitVersionOk(git, checkout))) return null;
  const listed = await git(["ls-remote", "origin", `refs/heads/${base}`], checkout);
  const mainSha = listed.stdout.split(/\s/)[0] ?? "";
  if (listed.code !== 0 || mainSha === "") return null;
  // Named with no destination and no remote-tracking map, so the objects arrive and no ref moves.
  await git(
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--refmap=",
      "origin",
      `refs/heads/${base}`,
      ...prs.map((pr) => `refs/pull/${pr.number}/head`),
    ],
    checkout,
  );
  const present = async (sha: string) =>
    sha !== "" && (await git(["cat-file", "-e", `${sha}^{commit}`], checkout)).code === 0;
  if (!(await present(mainSha))) return null;

  const found: FoundConflicts["prs"] = [];
  const cleanOnMain = new Map<string, { tree: string; head: string }>();
  for (const pr of prs) {
    if (!(await present(pr.headSha))) continue;
    const merged = await conflictsBetween(git, checkout, mainSha, pr.headSha);
    if (merged === null) continue;
    const behind = await git(["rev-list", "--count", `${pr.headSha}..${mainSha}`], checkout);
    found.push({ ref: pr.ref, conflicts: merged.files, behindBy: Number(behind.stdout.trim()) || 0 });
    if (merged.files.length === 0) cleanOnMain.set(pr.ref, { tree: merged.tree, head: pr.headSha });
  }

  const overlaps: FoundConflicts["overlaps"] = [];
  const inQueue = queued.filter((ref) => cleanOnMain.has(ref));
  for (const [index, first] of inQueue.entries()) {
    const landed = cleanOnMain.get(first);
    if (landed === undefined) continue;
    const commit = await git(
      [...BUILDER, "commit-tree", landed.tree, "-p", mainSha, "-p", landed.head, "-m", `${first} on main`],
      checkout,
    );
    if (commit.code !== 0) continue;
    for (const second of inQueue.slice(index + 1)) {
      const next = cleanOnMain.get(second);
      if (next === undefined) continue;
      const both = await conflictsBetween(git, checkout, commit.stdout.trim(), next.head);
      if (both !== null && both.files.length > 0) overlaps.push({ a: first, b: second, files: both.files });
    }
  }
  return { mainSha, prs: found, overlaps };
}
