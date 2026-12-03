import { type Contract, contracts, type ErrorBody, OpEnvelope } from "@octotrack/core/contracts";
import type { Bootstrap } from "@octotrack/core/schemas";
import { z } from "zod";

export class ApiError extends Error {
  readonly code: string;
  readonly hint: string | null;

  constructor(body: ErrorBody) {
    super(body.message);
    this.code = body.code;
    this.hint = body.hint;
  }
}

function unwrap(body: unknown): unknown {
  const envelope = OpEnvelope.parse(body);
  if (!envelope.ok) throw new ApiError(envelope.error);
  return envelope.data;
}

/** Runs an operation and validates the response against its contract. */
export async function callOp<I extends z.ZodType, O extends z.ZodType>(
  contract: Contract<I, O>,
  input: z.input<I>,
): Promise<z.output<O>> {
  const response = await fetch(`/api/ops/${contract.name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-octo-channel": "dashboard" },
    body: JSON.stringify({ input }),
  });
  return contract.output.parse(unwrap(await response.json()));
}

export async function fetchBootstrap(): Promise<Bootstrap> {
  const response = await fetch("/api/bootstrap");
  return contracts.dashboardBootstrap.output.parse(unwrap(await response.json()));
}

/** Has the server sync these repos from GitHub now, or every repo with a GitHub name. */
export async function syncGithub(repos: readonly string[] = []): Promise<void> {
  const response = await fetch("/api/github/sync", {
    method: "POST",
    headers: { "content-type": "application/json", "x-octo-channel": "dashboard" },
    body: JSON.stringify({ repos }),
  });
  unwrap(await response.json());
}

export const MergeResult = z.object({ ref: z.string(), merged: z.boolean(), message: z.string() });
export type MergeResult = z.infer<typeof MergeResult>;

/** The Merge button: the server merges through gh with the repo's method, then records what GitHub says. */
export async function mergePr(ref: string): Promise<MergeResult> {
  const response = await fetch("/api/github/merge", {
    method: "POST",
    headers: { "content-type": "application/json", "x-octo-channel": "dashboard" },
    body: JSON.stringify({ ref }),
  });
  return MergeResult.parse(unwrap(await response.json()));
}
