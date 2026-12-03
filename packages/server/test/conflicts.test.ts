import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findConflicts, type Git, gitRunner } from "../src/conflicts.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function git(cwd: string, ...args: string[]): string {
  const ran = Bun.spawnSync(["git", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    env: { ...process.env, ...IDENTITY },
  });
  if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr.toString()}`);
  return ran.stdout.toString().trim();
}

function write(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/**
 * A GitHub stand-in: a bare origin with main and three pull requests under refs/pull/N/head, as GitHub keeps them,
 * then main moved on (PR-86 merged) in a way that conflicts with the first. And the developer's own checkout of it.
 */
function repos() {
  const root = mkdtempSync(join(tmpdir(), "octo-conflicts-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  git(root, "init", "--bare", origin);
  git(root, "clone", origin, seed);
  write(seed, "src/store.ts", "store\nline two\n");
  write(seed, "src/rank.ts", "rank\nline two\n");
  git(seed, "add", ".");
  git(seed, "commit", "-m", "first");
  git(seed, "push", "origin", "main");
  const pull = (number: number, file: string, text: string) => {
    git(seed, "checkout", "-q", "-b", `pr${number}`, "main");
    write(seed, file, text);
    git(seed, "commit", "-am", `pr ${number}`);
    git(seed, "push", "origin", `pr${number}:refs/pull/${number}/head`);
    const sha = git(seed, "rev-parse", "HEAD");
    git(seed, "checkout", "-q", "main");
    return sha;
  };
  const one = pull(1, "src/store.ts", "store by one\nline two\n");
  const two = pull(2, "src/rank.ts", "rank by two\nline two\n");
  const three = pull(3, "src/rank.ts", "rank by three\nline two\n");
  write(seed, "src/store.ts", "store on main\nline two\n");
  git(seed, "commit", "-am", "PR-86");
  git(seed, "push", "origin", "main");
  const main = git(seed, "rev-parse", "HEAD");
  const checkout = join(root, "checkout");
  git(root, "clone", "-q", origin, checkout);
  // The developer's checkout is behind, on a branch of its own, with work in progress.
  git(checkout, "reset", "-q", "--hard", "HEAD~1");
  git(checkout, "checkout", "-q", "-b", "my-work");
  write(checkout, "notes.txt", "unsaved\n");
  return { checkout, one, two, three, main };
}

const PRS = (r: ReturnType<typeof repos>) => [
  { ref: "PR-1", number: 1, headSha: r.one },
  { ref: "PR-2", number: 2, headSha: r.two },
  { ref: "PR-3", number: 3, headSha: r.three },
];

describe("conflicts from git merge-tree in the repo's recorded checkout", () => {
  test("names the files each pull request conflicts with main in, how far behind it is, and overlaps", async () => {
    const r = repos();
    const found = await findConflicts(gitRunner(), r.checkout, "main", PRS(r), ["PR-2", "PR-3", "PR-1"]);
    expect(found).toEqual({
      mainSha: r.main,
      prs: [
        { ref: "PR-1", conflicts: ["src/store.ts"], behindBy: 1 },
        { ref: "PR-2", conflicts: [], behindBy: 1 },
        { ref: "PR-3", conflicts: [], behindBy: 1 },
      ],
      overlaps: [{ a: "PR-2", b: "PR-3", files: ["src/rank.ts"] }],
    });
  });

  test("fetches objects only: no branch added or moved, the working tree and HEAD untouched", async () => {
    const r = repos();
    const refs = git(r.checkout, "for-each-ref", "--format=%(refname) %(objectname)");
    const head = git(r.checkout, "rev-parse", "HEAD");
    const status = git(r.checkout, "status", "--porcelain");
    await findConflicts(gitRunner(), r.checkout, "main", PRS(r), ["PR-2", "PR-3"]);
    expect(git(r.checkout, "for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs);
    expect(git(r.checkout, "rev-parse", "HEAD")).toBe(head);
    expect(git(r.checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("my-work");
    expect(git(r.checkout, "status", "--porcelain")).toBe(status);
  });

  test("a pull request whose head cannot be fetched is left out rather than guessed", async () => {
    const r = repos();
    const found = await findConflicts(
      gitRunner(),
      r.checkout,
      "main",
      [...PRS(r), { ref: "PR-9", number: 9, headSha: "0123456789abcdef0123456789abcdef01234567" }],
      [],
    );
    expect(found?.prs.map((pr) => pr.ref)).toEqual(["PR-1", "PR-2", "PR-3"]);
  });

  test("git older than 2.38 has no merge-tree --write-tree: nothing is found, and GitHub's flag stands", async () => {
    const old: Git = async (args) =>
      args[0] === "version"
        ? { code: 0, stdout: "git version 2.37.1\n", stderr: "" }
        : { code: 1, stdout: "", stderr: "not run" };
    expect(await findConflicts(old, "/nowhere", "main", [], [])).toBeNull();
  });
});
