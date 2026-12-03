import { contracts as c, PrStateKind } from "@octotrack/core";
import { z } from "zod";
import { UsageError } from "../args.ts";
import type { Command } from "../command.ts";
import * as r from "../render.ts";
import { compact } from "./shared.ts";

const STRING = { type: "string" } as const;

const MergeReply = z.object({
  cursor: z.number(),
  data: z.object({ ref: z.string(), merged: z.boolean(), message: z.string() }),
});

/** The words after the ones a command names, as one sentence; empty when none were given. */
function rest(positionals: readonly string[], from: number): string {
  return positionals.slice(from).join(" ").trim();
}

/**
 * A repo's merge queue (D20): agents order it among themselves, in the open, and the developer merges what they say
 * is ready. Every command here is open to every agent.
 */
export const queueCommands: Command[] = [
  {
    path: ["queue"],
    usage: "[REPO]",
    summary:
      "Show each repo's merge queue in order: every entry's state in its agent's words, the facts beside it, and what is not queued",
    examples: ["octo queue", "octo queue OCT"],
    ops: [c.queueShow.name],
    async run({ client, out }, args) {
      const repo = args.positionals[0];
      const outcome = await client.call(c.queueShow, compact({ repo }));
      out.result(outcome, () => r.renderQueues(outcome.data));
    },
  },
  {
    path: ["queue", "add"],
    usage: "<PR> [why]",
    summary:
      "Put a pull request at the back of its repo's merge queue; the reply gives its place and what is ahead",
    examples: ['octo queue add PR-12 "Lands after the store split"'],
    ops: [c.queueAdd.name],
    async run({ client, out }, args) {
      const why = rest(args.positionals, 1);
      const outcome = await client.call(
        c.queueAdd,
        compact({ ref: args.requirePositional(0, "PR"), why: why === "" ? undefined : why }),
      );
      out.result(outcome, () => r.renderPlace(outcome.data));
    },
  },
  {
    path: ["queue", "out"],
    usage: "<PR> [why]",
    summary: "Take a pull request out of its repo's merge queue; its agent is told why",
    examples: ['octo queue out PR-12 "Needs another pass"'],
    ops: [c.queueOut.name],
    async run({ client, out }, args) {
      const why = rest(args.positionals, 1);
      const outcome = await client.call(
        c.queueOut,
        compact({ ref: args.requirePositional(0, "PR"), why: why === "" ? undefined : why }),
      );
      out.result(outcome, () => r.renderPlace(outcome.data));
    },
  },
  {
    path: ["queue", "move"],
    usage: "<PR> (--before <PR> | --after <PR> | --first | --last) <why>",
    summary:
      "Move an entry in its repo's merge queue, any entry, with a reason every agent reads; the agents whose entries moved are told",
    options: {
      before: { ...STRING, description: "Put it just before this entry" },
      after: { ...STRING, description: "Put it just after this entry" },
      first: { type: "boolean", description: "Put it first" },
      last: { type: "boolean", description: "Put it last" },
    },
    examples: [
      'octo queue move PR-93 --after PR-90 "both change store.ts"',
      'octo queue move PR-12 --first "a fix"',
    ],
    ops: [c.queueMove.name],
    async run({ client, out }, args) {
      const why = rest(args.positionals, 1);
      if (why === "") throw new UsageError("Say why: every agent and the developer read it");
      const outcome = await client.call(
        c.queueMove,
        compact({
          ref: args.requirePositional(0, "PR"),
          before: args.str("before"),
          after: args.str("after"),
          first: args.flag("first") ? true : undefined,
          last: args.flag("last") ? true : undefined,
          why,
        }),
      );
      out.result(outcome, () => r.renderPlace(outcome.data));
    },
  },
  {
    path: ["queue", "hold"],
    usage: "<REPO> <why>",
    summary: "Hold a repo's merge queue, with a reason the developer sees first",
    examples: ['octo queue hold OCT "main is red since PR-15"'],
    ops: [c.queueHold.name],
    async run({ client, out }, args) {
      const why = rest(args.positionals, 1);
      if (why === "") throw new UsageError("Say why it is held");
      const outcome = await client.call(c.queueHold, { repo: args.requirePositional(0, "REPO"), why });
      out.result(outcome, () => r.renderQueues([outcome.data]));
    },
  },
  {
    path: ["queue", "resume"],
    usage: "<REPO> [why]",
    summary: "Resume a held merge queue",
    examples: ['octo queue resume OCT "main is green again"'],
    ops: [c.queueResume.name],
    async run({ client, out }, args) {
      const why = rest(args.positionals, 1);
      const outcome = await client.call(
        c.queueResume,
        compact({ repo: args.requirePositional(0, "REPO"), why: why === "" ? undefined : why }),
      );
      out.result(outcome, () => r.renderQueues([outcome.data]));
    },
  },
  {
    path: ["queue", "set"],
    usage: "<REPO> [--method merge|squash|rebase] [--in <folder> -- <command> [args...]] [--no-after-merge]",
    summary:
      "Set a repo's merge method, used by the Merge button, and a command run after each merge: an argument list run with no shell, in an absolute folder",
    options: {
      method: { ...STRING, description: "merge, squash or rebase" },
      in: { ...STRING, description: "The absolute folder the after-merge command runs in" },
      "no-after-merge": { type: "boolean", description: "Run nothing after a merge" },
    },
    examples: [
      "octo queue set OCT --method rebase",
      "octo queue set OCT --in /srv/octotrack -- bun run deploy",
      "octo queue set OCT --no-after-merge",
    ],
    ops: [c.queueSet.name],
    async run({ client, out }, args) {
      const repo = args.requirePositional(0, "REPO");
      const argv = args.positionals.slice(1);
      const folder = args.str("in");
      const clear = args.flag("no-after-merge");
      if (clear && (argv.length > 0 || folder !== undefined)) {
        throw new UsageError("--no-after-merge takes no command or folder");
      }
      if (!clear && argv.length > 0 !== (folder !== undefined)) {
        throw new UsageError("An after-merge command needs both --in <folder> and the command after --");
      }
      const method = args.str("method");
      const afterMerge = clear ? null : folder === undefined ? undefined : { argv, in: folder };
      const outcome = await client.call(c.queueSet, compact({ repo, mergeMethod: method, afterMerge }));
      out.result(outcome, () => r.renderQueues([outcome.data]));
    },
  },
  {
    path: ["pr", "state"],
    usage: "<PR> <ready|working|waiting|blocked> [label] [detail]",
    summary:
      "Set a pull request's state in your own words: a kind, a short label, and detail as long as it needs. Ready queues it",
    examples: [
      'octo pr state PR-90 working "Fixing conflict" "merging main in; the rank columns moved"',
      'octo pr state PR-93 waiting "Waiting for PR-90"',
    ],
    ops: [c.prState.name],
    async run({ client, out }, args) {
      const kind = PrStateKind.safeParse(args.requirePositional(1, "kind"));
      if (!kind.success) throw new UsageError("The kind is one of: ready, working, waiting, blocked");
      const label = args.positionals[2];
      const detail = rest(args.positionals, 3);
      const outcome = await client.call(
        c.prState,
        compact({
          ref: args.requirePositional(0, "PR"),
          kind: kind.data,
          label,
          detail: detail === "" ? undefined : detail,
        }),
      );
      out.result(outcome, () => r.renderPlace(outcome.data));
    },
  },
  {
    path: ["pr", "merge"],
    usage: "<PR>",
    summary:
      "Merge a pull request through gh with its repo's merge method, as the dashboard's Merge button does: the developer's to do, never automatic",
    examples: ["octo pr merge PR-90 --me"],
    // The server runs gh and then syncs the pull request, so the merge is recorded as GitHub reports it; then it checks
    // the rest of the queue against the new main and runs the repo's after-merge command.
    ops: [c.prSync.name, c.queueFacts.name, c.queueAfterMerge.name],
    async run({ client, out }, args) {
      const ref = args.requirePositional(0, "PR");
      const reply = MergeReply.parse(await client.post("/api/github/merge", { ref }));
      const data = reply.data;
      out.result(
        { data, driftOpened: [], notices: [], cursor: reply.cursor },
        () => (data.merged ? `${r.bold(data.ref)} merged. ${data.message}` : r.red(data.message)),
        data.merged,
      );
      return data.merged ? 0 : 1;
    },
  },
];
