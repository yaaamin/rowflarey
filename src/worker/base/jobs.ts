import { z } from "zod";
import type { Actor, BaseStore, MutationResult } from "./store";
import type { JobInfo } from "../../shared/types";

export const bulkRequest = z.object({
  requestId: z.string().min(8).max(100),
  tableId: z.string().min(1),
  filters: z.object({
    conjunction: z.enum(["and", "or"]),
    conditions: z.array(z.object({
      fieldId: z.string(), op: z.enum(["eq", "neq", "contains", "ncontains", "empty", "notempty", "gt", "gte", "lt", "lte", "anyOf", "noneOf", "allOf"]),
      value: z.unknown().optional(),
    })).max(20),
  }),
  selection: z.object({
    snapshot: z.number().int().nonnegative(),
    expected: z.number().int().nonnegative(),
    search: z.string().max(4096),
    exclude: z.array(z.number().int().positive()).max(2000),
  }).strict().optional(),
  cells: z.record(z.string(), z.unknown()),
}).strict().refine(r => !!r.selection || r.filters.conditions.length > 0);
export type BulkRequest = z.infer<typeof bulkRequest>;
export interface BulkStatus {
  id: number;
  status: "queued" | "completed" | "failed" | "cancelled" | "denied";
  total: number;
  done: number;
  skipped: number;
  conflicts: number;
  attempts: number;
  retryAt: number;
  error: string | null;
}
interface BulkRow extends BulkStatus {
  actor: string;
  session: string;
  request: string;
  schema_version: string;
  cursor: number;
}
const BATCH = 100;
const RETENTION = 7 * 86400000;
const statusColumns = "id,status,total,done,skipped,conflicts,attempts,retryAt,error";

// Bulk jobs and maintenance have separate queues. A slow user request cannot
// prevent a pending formula from making progress on the same alarm.
export class BaseJobs {
  constructor(private store: BaseStore) {
    const { sql } = store;
    sql.exec(`CREATE TABLE IF NOT EXISTS _bulk_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, principal TEXT NOT NULL, actor TEXT NOT NULL, session TEXT NOT NULL,
      request_key TEXT NOT NULL, request TEXT NOT NULL, schema_version TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
      total INTEGER DEFAULT 0, done INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, conflicts INTEGER DEFAULT 0,
      cursor INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0, retryAt INTEGER DEFAULT 0, error TEXT, finished INTEGER,
      UNIQUE(principal,request_key))`);
    sql.exec("CREATE INDEX IF NOT EXISTS _bulk_due ON _bulk_jobs(status,retryAt)");
    sql.exec(`CREATE TABLE IF NOT EXISTS _bulk_rows (job INTEGER, id INTEGER, revision INTEGER NOT NULL, PRIMARY KEY(job,id))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _trigger_wait (id INTEGER PRIMARY KEY, automation TEXT, payload TEXT)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _job_retry (id INTEGER PRIMARY KEY, attempts INTEGER, retryAt INTEGER, error TEXT)`);
  }

  status(user: string, id: number) {
    return this.store.one<BulkStatus>(`SELECT ${statusColumns} FROM _bulk_jobs WHERE principal=? AND id=?`, user, id);
  }

  submit(actor: Actor, session: string, request: BulkRequest) {
    const s = this.store;
    const encoded = JSON.stringify(request, (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    return s.atomic(() => {
      s.sql.exec("DELETE FROM _bulk_jobs WHERE finished < ?", Date.now() - RETENTION);
      const previous = s.one<BulkRow>("SELECT * FROM _bulk_jobs WHERE principal=? AND request_key=?", actor.userId, request.requestId);
      if (previous) {
        if (previous.request !== encoded) return null;
        return this.status(actor.userId, previous.id)!;
      }
      const { phys, where, checkCount } = s.bulkSelection(request);
      const id = s.one<{ id: number }>(`INSERT INTO _bulk_jobs(principal,actor,session,request_key,request,schema_version)
        VALUES (?,?,?,?,?,?) RETURNING id`, actor.userId, JSON.stringify(actor), session, request.requestId, encoded, s.meta("version"))!.id;
      s.sql.exec(`INSERT INTO _bulk_rows SELECT ?,id,revision FROM ${phys} WHERE ${where.sql}`,
        id, ...(where.params as SqlStorageValue[]));
      const total = s.one<{ n: number }>("SELECT count(*) AS n FROM _bulk_rows WHERE job=?", id)!.n;
      checkCount(total);
      s.sql.exec("UPDATE _bulk_jobs SET total=? WHERE id=?", total, id);
      if (!total) this.finish(id, "completed");
      return this.status(actor.userId, id)!;
    });
  }

  private finish(id: number, state: BulkStatus["status"], error: string | null = null): undefined {
    const { sql } = this.store;
    sql.exec("UPDATE _bulk_jobs SET status=?, error=?, finished=?, session='', retryAt=0 WHERE id=?", state, error, Date.now(), id);
    sql.exec("DELETE FROM _bulk_rows WHERE job=?", id);
  }

  cancel(user: string, id: number) {
    return this.store.atomic(() => {
      if (this.status(user, id)?.status === "queued") this.finish(id, "cancelled");
      return this.status(user, id);
    });
  }

  hasBulk() {
    return !!this.store.one("SELECT 1 FROM _bulk_jobs WHERE status='queued' LIMIT 1");
  }

  private nextBulk() {
    return this.store.one<BulkRow>("SELECT * FROM _bulk_jobs WHERE status='queued' AND retryAt<=? ORDER BY retryAt,id LIMIT 1", Date.now());
  }

  async step(authorize: (actor: Actor, session: string) => Promise<boolean>): Promise<MutationResult | undefined> {
    const s = this.store;
    const job = this.nextBulk();
    if (!job) return;
    const actor: Actor = JSON.parse(job.actor);
    try {
      const allowed = await authorize(actor, job.session);
      return s.atomic(() => {
        // Cancellation or another alarm may have advanced this job during authorization.
        if (!s.one("SELECT 1 FROM _bulk_jobs WHERE id=? AND status='queued' AND cursor=? AND attempts=?", job.id, job.cursor, job.attempts)) return;
        if (!allowed) return this.finish(job.id, "denied", "Write access expired or was revoked");
        if (job.schema_version !== s.meta("version")) return this.finish(job.id, "failed", "The base schema changed. Submit a new selection.");
        const { tableId, cells }: BulkRequest = JSON.parse(job.request);
        const phys = s.table(tableId).phys;
        const batch = s.all<{ id: number; revision: number; current: number | null }>(`SELECT b.id,b.revision,r.revision AS current
          FROM _bulk_rows b LEFT JOIN ${phys} r ON r.id=b.id WHERE b.job=? AND b.id>? ORDER BY b.id LIMIT ?`, job.id, job.cursor, BATCH);
        const updates = batch.filter(r => r.current === r.revision).map(({ id, revision }) => ({ id, revision, cells }));
        const skipped = batch.filter(r => r.current === null).length;
        const result = updates.length ? s.withActivitySource("bulk", () => s.updateRows(actor, tableId, updates)) : undefined;
        if (!batch.length) throw new Error("Missing bulk selection");
        const cursor = batch[batch.length - 1].id;
        s.sql.exec(`UPDATE _bulk_jobs SET cursor=?,done=done+?,skipped=skipped+?,conflicts=conflicts+?,attempts=0,retryAt=?,error=NULL WHERE id=?`,
          cursor, batch.length, skipped, batch.length - skipped - updates.length, Date.now(), job.id);
        s.sql.exec("DELETE FROM _bulk_rows WHERE job=? AND id<=?", job.id, cursor);
        if (job.done + batch.length >= job.total) this.finish(job.id, "completed");
        return result;
      });
    } catch {
      s.atomic(() => {
        if (!s.one("SELECT 1 FROM _bulk_jobs WHERE id=? AND status='queued' AND cursor=? AND attempts=?", job.id, job.cursor, job.attempts)) return;
        if (job.attempts >= 3) return this.finish(job.id, "failed", "Batch failed after three retries");
        s.sql.exec("UPDATE _bulk_jobs SET attempts=attempts+1,retryAt=?,error='Batch failed. Retrying.' WHERE id=?", Date.now() + 1000 * 10 ** job.attempts, job.id);
      });
    }
  }

  progress(): JobInfo[] {
    return this.store.all<JobInfo>(`SELECT -id AS id, 'bulk' AS kind, 'Updating records' AS label, done,total,skipped,conflicts,retryAt,error
      FROM _bulk_jobs WHERE status='queued' ORDER BY id`);
  }

  nextWake(): number | null {
    return this.store.one<{ due: number | null }>(`SELECT min(due) AS due FROM (
      SELECT retryAt AS due FROM _bulk_jobs WHERE status='queued'
      UNION ALL SELECT CASE WHEN r.id IS NULL THEN 0 ELSE r.retryAt END FROM _jobs j LEFT JOIN _job_retry r ON j.id=r.id
      WHERE j.id=(SELECT min(id) FROM _jobs))`)!.due;
  }

  failed(id: number) {
    const attempt = (this.store.one<{ attempts: number }>("SELECT attempts FROM _job_retry WHERE id=?", id)?.attempts ?? 0) + 1;
    const next = attempt > 3 ? null : Date.now() + 1000 * 10 ** (attempt - 1);
    this.store.sql.exec("INSERT OR REPLACE INTO _job_retry VALUES (?,?,?,?)", id, attempt, next, next ? "Retry scheduled" : "Computation paused. Retry required.");
  }

  retry(id: number) {
    this.store.sql.exec("DELETE FROM _job_retry WHERE id=?", id);
  }
}
