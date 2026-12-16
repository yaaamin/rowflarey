import { z } from "zod";
import type { BaseStore } from "../base/store";
import type { Env } from "../env";
import { assertFresh, baseCatalog, baseProjection, baseValues, columns, fixed, load, section } from "./base";
import * as d1 from "./control-plane";

// Each page is an independent request. Cursors are source-local and never
// compared with target rowids, which can change after logical restoration.
const cursor = z.array(z.union([z.int(), z.string()])).min(1).max(2);
export const pageOperation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("catalog") }),
  z.object({ op: z.literal("read"), name: z.string(), after: cursor.optional() }),
  z.object({ op: z.literal("write"), first: z.boolean(), part: section }),
  z.object({ op: z.literal("fresh") }),
  z.object({ op: z.literal("arm") }),
]);
export type PageOperation = z.infer<typeof pageOperation>;
const rowLimit = 40;
const pageBytes = 2 * 1024 * 1024;

export async function databasePage(env: Env, action: PageOperation, at: number) {
  const db = env.DB;
  const restoring = env.RECOVERY_MODE === "restore";
  if (action.op === "catalog") {
    const installed = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_rowflare_schema'").first();
    if (installed && await db.prepare("SELECT max(version) AS version FROM _rowflare_schema").first<number>("version") !== d1.installedSchema) {
      throw new Error("Unexpected D1 version");
    }
    const checks = await db.batch(d1.integrityChecks(db, restoring));
    if (checks.some(check => check.results.length) || !await db.prepare("SELECT id FROM instance_settings WHERE id=1").first()) {
      throw new Error("Invalid D1 references or credentials");
    }
    return { names: d1.tables };
  }
  if (action.op !== "read" && action.op !== "write") throw new Error("Invalid database action");
  const name = d1.tables.find(n => n === (action.op === "read" ? action.name : action.part.name));
  if (!name) throw new Error("Unknown D1 table");
  const fields = d1.columns[name].split(",");
  if (action.op === "write") {
    const { rows, columns: supplied } = action.part;
    if (!restoring || rows.length > rowLimit || JSON.stringify(fields) !== JSON.stringify(supplied)) throw new Error("Invalid D1 page");
    await d1.checkRows(name, rows, env.SECRET_KEY);
    const insert = db.prepare(`INSERT INTO ${name} (${d1.columns[name]}) VALUES (${fields.map(() => "?").join(",")})`);
    if (rows.length) await db.batch(rows.map(row => insert.bind(...row)));
    return {};
  }
  const where = action.after ? "WHERE rowid > ?" : "";
  const query = db.prepare(`SELECT rowid AS _cursor,${d1.projection(name, at, restoring)} FROM ${name} ${where} ORDER BY rowid LIMIT ${rowLimit}`);
  const result = await (action.after ? query.bind(action.after[0]) : query).all<Record<string, string | number | null>>();
  const rows = result.results.map(row => fields.map(field => row[field]));
  await d1.checkRows(name, rows, env.SECRET_KEY);
  const next = rows.length === rowLimit ? [result.results.at(-1)!._cursor] : null;
  return { part: { name, columns: fields, sequence: null, rows }, next };
}

function physical(name: string) {
  return /^(?:[tl]_[1-9]\d*|k_[A-Za-z0-9_]{3,40})$/.test(name);
}

export async function objectPage(s: BaseStore, id: string, action: PageOperation, at: number, restoring: boolean) {
  if (action.op === "catalog") {
    const names = baseCatalog(s, id);
    if (restoring && s.one("SELECT 1 FROM _bulk_jobs WHERE session<>'' OR status='queued' LIMIT 1")) throw new Error("Unsafe bulk job");
    return { names };
  }
  if (action.op === "read") {
    const { name, after } = action;
    if (s.meta("baseId") !== id || (!fixed.includes(name) && !physical(name))) throw new Error("Invalid base page");
    if (name === "_jobs" && s.one("SELECT 1 FROM _jobs WHERE kind='airtable' LIMIT 1")) throw new Error("Active import");
    const fields = columns(s, name);
    const pair = name.startsWith("l_");
    const order = pair ? "a,b" : name === "_meta" ? "k" : "rowid";
    const where = after ? `WHERE (${order}) > (${pair ? "?,?" : "?"})` : "";
    const sequence = s.one<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name=?", name)?.seq ?? null;
    const rows: z.infer<typeof section>["rows"] = [];
    let next: (string | number)[] | null = null;
    if (restoring || name !== "_bulk_rows") {
      const fieldsSQL = baseProjection(name, fields, !restoring);
      const sql = `SELECT ${pair ? "" : `${order} AS _cursor,`}${fieldsSQL} FROM ${name} ${where} ORDER BY ${order} LIMIT 501`;
      let size = 0;
      for (const row of s.sql.exec(sql, ...(after ?? []))) {
        if (rows.length === 500 || size >= pageBytes) break;
        const values = baseValues(name, fields, row, at, !restoring);
        size += new TextEncoder().encode(JSON.stringify(values)).length;
        rows.push(values);
        next = pair ? [Number(row.a), Number(row.b)] : [row._cursor as number | string];
      }
      if (rows.length < 500 && size < pageBytes) next = null;
    }
    return { part: { name, columns: fields, sequence, rows }, next };
  }
  if (!restoring) throw new Error("Read-only recovery deployment");
  if (action.op === "fresh") {
    if (await s.storage.getAlarm() !== null) throw new Error("Target has an alarm");
    assertFresh(s);
  } else if (action.op === "write") {
    const part = action.part;
    if (part.rows.length > 500) throw new Error("Excessive page size");
    // Constructors may run between requests. Keep the storage version installed.
    if (part.name === "_meta") part.rows = part.rows.filter(row => row[0] !== "storageVersion");
    s.storage.transactionSync(() => load(s, part, action.first));
    s.invalidate();
  } else {
    if (s.meta("baseId") !== id) throw new Error("Wrong base");
    await s.storage.setAlarm(Date.now() + 60_000);
  }
  return {};
}
