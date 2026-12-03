import {
  BatchRequest,
  type Caller,
  Channel,
  contracts,
  type ErrorBody,
  type Hub,
  type StreamMessage,
  OctoError,
  SCHEMA_VERSION,
  toErrorBody,
  type Tracker,
  WatchWaitRequest,
  type WatchWaitResponse,
} from "@octotrack/core";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { BUILD_ID } from "./build.ts";
import type { MergeResult } from "./mergequeue.ts";
import type { PrSync } from "./prsync.ts";

export interface AppOptions {
  tracker: Tracker;
  hub: Hub;
  /** Serves the built dashboard. Injected so that this file stays free of runtime specifics. */
  assets?: (path: string) => Promise<Response | null>;
  /** Which build answers, sent with every response. Defaults to this process's own. */
  build?: string;
  /** The Web Push public key browsers subscribe with; none means notifications are off. */
  pushKey?: string;
  /** Pulls PR state from GitHub now, for these repos or every repo a project names. Only where `gh` can run. */
  syncPrs?: PrSync;
  /** Merges a pull request through gh with its repo's method: the Merge button, the developer's to press (D20). */
  mergePr?: (ref: string) => Promise<MergeResult>;
  /** Hostnames accepted in the Host header. See docs/DESIGN.md, D10. */
  allowedHosts?: readonly string[];
  /** How long a stream stays quiet before sending a keepalive. */
  keepaliveMs?: number;
}

export const DEFAULT_HOSTS: readonly string[] = ["127.0.0.1", "localhost", "[::1]"];
const DEFAULT_HOLD_MS = 25_000;
const SSE_RETRY_MS = 1000;

const OpBody = z.object({ input: z.unknown().optional() });
const SyncBody = z.object({ repos: z.array(z.string()).optional() });
const MergeBody = z.object({ ref: z.string().min(1) });

function statusFor(code: string): ContentfulStatusCode {
  switch (code) {
    case "invalid_input":
    case "invalid_query":
      return 400;
    case "not_found":
    case "unknown_op":
      return 404;
    case "conflict":
    case "version_mismatch":
      return 409;
    case "forbidden":
      return 403;
    default:
      return 500;
  }
}

function hostnameOf(host: string): string {
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : (host.split(":")[0] ?? host);
}

/** Header values are limited to Latin-1, so the client percent-encodes names. */
function decodeHeader(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function callerFrom(header: (name: string) => string | undefined): Caller {
  const claimed = Channel.safeParse(header("x-octo-channel"));
  const parsedChannel = claimed.success ? claimed.data : "cli";
  const said = decodeHeader(header("x-octo-said"))?.trim();
  const named = decodeHeader(header("x-octo-actor"))?.trim();
  const checkout = decodeHeader(header("x-octo-checkout"))?.trim();
  // A call that names an agent is never the developer, whatever else it claims: only the developer's own name, or none.
  const agentNamed = named !== undefined && named !== "" && named !== "dev";
  const developer = header("x-octo-developer") === "1" && !agentNamed;
  const channel = agentNamed && parsedChannel === "dashboard" ? "cli" : parsedChannel;
  const anonymous = (named === undefined || named === "") && channel !== "dashboard" && !developer;
  return {
    actor: named || (channel === "dashboard" || developer ? "dev" : "agent"),
    channel,
    developer,
    ...(anonymous ? { anonymous } : {}),
    ...(checkout === undefined || checkout === "" ? {} : { checkout }),
    ...(said === undefined || said === "" ? {} : { said }),
  };
}

function describeOp(op: ReturnType<Tracker["listOps"]>[number]) {
  return {
    name: op.name,
    summary: op.summary,
    mutates: op.mutates,
    input: z.toJSONSchema(op.input, { io: "input", unrepresentable: "any" }),
    output: z.toJSONSchema(op.output, { unrepresentable: "any" }),
  };
}

export function createApp(options: AppOptions): Hono {
  const { tracker, hub, assets, syncPrs, mergePr } = options;
  const allowedHosts = options.allowedHosts ?? DEFAULT_HOSTS;
  const keepaliveMs = options.keepaliveMs ?? 15_000;
  const build = options.build ?? BUILD_ID;
  const app = new Hono();

  // No authentication, but a web page the developer happens to visit must not be able to approve decisions.
  app.use("*", async (c, next) => {
    c.header("x-octo-build", build);
    const host = c.req.header("host");
    if (host !== undefined && !allowedHosts.includes(hostnameOf(host))) {
      return c.json({ ok: false, error: errorBody("forbidden", `Host ${host} is not allowed`) }, 403);
    }
    if (c.req.method === "POST" && !c.req.header("content-type")?.startsWith("application/json")) {
      return c.json({ ok: false, error: errorBody("invalid_input", "POST requires application/json") }, 415);
    }
    await next();
  });

  app.onError((error, c) => {
    const body = toErrorBody(error);
    c.header("x-octo-build", build);
    return c.json({ ok: false, error: body }, statusFor(body.code));
  });

  app.get("/api/health", (c) =>
    c.json({ ok: true, cursor: tracker.cursor(), pid: serverPid(), schema: SCHEMA_VERSION, build }),
  );

  app.get("/api/push/key", (c) => c.json({ ok: true, publicKey: options.pushKey ?? null }));

  app.get("/api/ops", (c) => c.json({ ok: true, data: tracker.listOps().map(describeOp) }));

  app.get("/api/ops/:name", (c) => {
    const op = tracker.listOps().find((item) => item.name === c.req.param("name"));
    if (op === undefined) throw new OctoError("unknown_op", `Unknown operation "${c.req.param("name")}"`);
    return c.json({ ok: true, data: describeOp(op) });
  });

  app.post("/api/ops/:name", async (c) => {
    const body = OpBody.parse(await c.req.json());
    const caller = callerFrom((name) => c.req.header(name));
    const outcome = tracker.execute(c.req.param("name"), body.input, caller);
    return c.json({
      ok: true,
      data: outcome.data,
      driftOpened: outcome.driftOpened,
      cursor: outcome.cursor,
      notices: outcome.notices,
    });
  });

  app.post("/api/batch", async (c) => {
    const parsed = BatchRequest.safeParse(await c.req.json());
    if (!parsed.success) {
      throw new OctoError("invalid_input", `Invalid batch: ${z.prettifyError(parsed.error)}`);
    }
    const caller = callerFrom((name) => c.req.header(name));
    return c.json(tracker.batch(parsed.data, caller));
  });

  app.post("/api/watch/wait", async (c) => {
    const parsed = WatchWaitRequest.safeParse(await c.req.json());
    if (!parsed.success) {
      throw new OctoError("invalid_input", `Invalid wait: ${z.prettifyError(parsed.error)}`);
    }
    const caller = callerFrom((name) => c.req.header(name));
    const deadline = Date.now() + (parsed.data.holdMs ?? DEFAULT_HOLD_MS);
    while (true) {
      const results = tracker.call(contracts.watchCheck, { refs: parsed.data.refs }, caller);
      const remaining = deadline - Date.now();
      const fired = results.some((result) => result.fired);
      if (fired || remaining <= 0) {
        const response: WatchWaitResponse = {
          fired,
          results,
          cursor: tracker.cursor(),
          notices: tracker.noticesFor(caller),
        };
        return c.json(response);
      }
      await hub.nextChange(remaining);
    }
  });

  // Plain GET so that index.html can preload it, which starts the fetch before any JS has been parsed.
  app.get("/api/bootstrap", (c) => {
    const query = c.req.query("q");
    const view = c.req.query("view");
    const data = tracker.call(
      contracts.dashboardBootstrap,
      { ...(query === undefined ? {} : { query }), ...(view === undefined ? {} : { view }) },
      { actor: "dev", channel: "dashboard" },
    );
    return c.json({ ok: true, data, driftOpened: [], cursor: data.cursor });
  });

  app.post("/api/github/sync", async (c) => {
    if (syncPrs === undefined)
      throw new OctoError("invalid_input", "PR sync is not available on this server");
    // Anyone may ask: the server fetches from GitHub itself, and only it reports what GitHub says.
    const body = SyncBody.parse(await c.req.json());
    return c.json({ ok: true, data: await syncPrs(body.repos), driftOpened: [], cursor: tracker.cursor() });
  });

  app.post("/api/github/merge", async (c) => {
    if (mergePr === undefined)
      throw new OctoError("invalid_input", "Merging is not available on this server");
    const caller = callerFrom((name) => c.req.header(name));
    // The developer merges, in GitHub or with this button; agents say a pull request is ready instead (D20).
    if (!(caller.developer === true || caller.channel === "dashboard")) {
      throw new OctoError(
        "forbidden",
        "The developer merges pull requests",
        "Say it is ready instead: octo pr ready <PR> [why]. It joins its repo's merge queue.",
      );
    }
    const body = MergeBody.parse(await c.req.json());
    return c.json({ ok: true, data: await mergePr(body.ref), driftOpened: [], cursor: tracker.cursor() });
  });

  app.get("/api/stream", (c) => {
    const since = Number(c.req.query("since") ?? tracker.cursor());
    return streamSSE(c, async (stream) => {
      let closed = false;
      let wake: () => void = () => {};
      const queue: StreamMessage[] = [];
      const remove = hub.addStream((message) => {
        queue.push(message);
        wake();
      });
      stream.onAbort(() => {
        closed = true;
        wake();
      });
      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({ cursor: tracker.cursor() }),
        retry: SSE_RETRY_MS,
      });
      const missed = tracker.eventsSince(Number.isFinite(since) ? since : tracker.cursor());
      if (missed.length > 0)
        await stream.writeSSE({ event: "change", data: JSON.stringify({ events: missed }) });
      try {
        while (!closed) {
          const message = queue.shift();
          if (message !== undefined) {
            await stream.writeSSE(
              message.kind === "change"
                ? { event: "change", data: JSON.stringify({ events: message.events }) }
                : { event: "draft", data: JSON.stringify({ key: message.key }) },
            );
            continue;
          }
          const timedOut = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(true), keepaliveMs);
            wake = () => {
              clearTimeout(timer);
              resolve(false);
            };
          });
          if (timedOut && !closed) await stream.writeSSE({ event: "ping", data: "{}" });
        }
      } finally {
        remove();
      }
    });
  });

  app.all("/api/*", (c) =>
    c.json(
      { ok: false, error: errorBody("not_found", `No such endpoint: ${c.req.method} ${c.req.path}`) },
      404,
    ),
  );

  app.get("*", async (c) => {
    const response = assets === undefined ? null : await assets(c.req.path);
    if (response !== null) return response;
    return c.text("The dashboard has not been built. Run: bun run build", 503);
  });

  return app;
}

function errorBody(code: string, message: string): ErrorBody {
  return { code, message, hint: null };
}

function serverPid(): number | null {
  return typeof globalThis.process?.pid === "number" ? globalThis.process.pid : null;
}
