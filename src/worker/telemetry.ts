import type { Next } from "hono";
import { routePath } from "hono/route";
import type { AppContext } from "./access";
import type { BaseStore } from "./base/store";

// Only pass server-generated IDs, registered route patterns, enums and counts.
// Never serialize request URLs, Hono contexts, query inputs or thrown errors.
export async function requestTelemetry(c: AppContext, next: Next) {
  const requestId = crypto.randomUUID();
  c.set("requestId", requestId);
  c.header("X-Request-Id", requestId);
  const start = Date.now();
  await next();
  const status = c.res.status;
  // Direct responses (such as downloaded files) bypass Hono's prepared headers.
  // Reconstructing an upgrade response would discard its WebSocket.
  if (status !== 101 && !c.res.headers.has("X-Request-Id")) c.header("X-Request-Id", requestId);
  if (status < 500 && c.env.OPERATION_LOGS !== "true") return;
  const method = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"].includes(c.req.method) ? c.req.method : "OTHER";
  const line = JSON.stringify({ event: "http", requestId, method, route: routePath(c, -1), status, durationMs: Date.now() - start });
  if (status >= 500) console.error(line);
  else console.log(line);
}

export async function observeQuery<T extends { rows: unknown[] }>(c: AppContext, kind: "window" | "records" | "formula", run: () => Promise<T>): Promise<T> {
  if (c.env.OPERATION_LOGS !== "true") return run();
  const start = Date.now();
  let rows: number | undefined;
  try {
    const result = await run();
    rows = result.rows.length;
    return result;
  } finally {
    console.log(JSON.stringify({ event: "query", requestId: c.get("requestId"), kind, durationMs: Date.now() - start, rows, failed: rows === undefined }));
  }
}

export function alarmTelemetry(store: BaseStore, start: number, failed: boolean, sockets: number) {
  try {
    // Bound the work even when a stalled queue contains millions of cells.
    const counts = store.one(`SELECT
      (SELECT count(*) FROM (SELECT 1 FROM _jobs LIMIT 1001)) AS computation,
      (SELECT count(*) FROM (SELECT 1 FROM _job_retry WHERE retryAt IS NULL LIMIT 1001)) AS paused,
      (SELECT count(*) FROM (SELECT 1 FROM _bulk_jobs WHERE status='queued' LIMIT 1001)) AS bulk,
      (SELECT count(*) FROM (SELECT 1 FROM _trigger_wait LIMIT 1001)) AS triggers,
      (SELECT count(*) FROM (SELECT 1 FROM _auto_runs WHERE status IN ('running','queued','waiting_retry') LIMIT 1001)) AS automations,
      (SELECT count(*) FROM (SELECT 1 FROM _ai_queue LIMIT 1001)) AS ai`);
    console.log(JSON.stringify({ event: "alarm", durationMs: Date.now() - start, failed, sockets, counts }));
  } catch {
    // A telemetry read must not trigger a retry of a completed job.
    console.error('{"event":"alarm_metrics_failed"}');
  }
}
