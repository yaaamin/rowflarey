import { z } from "zod";
import { isSafeId } from "../../shared/ids";
import { keyTableOf } from "../../shared/matches";
import { createPhysicalTable } from "../base/physical";
import { STORAGE_VERSION } from "../base/history";
import type { BaseStore } from "../base/store";
import { seal, sha256, unseal, type RecoveryKeys } from "./crypto";

export const fixed = [
  "_meta", "_tables", "_fields", "_views", "_dashboards", "_files", "_keys", "_changes", "_deleted",
  "_jobs", "_job_retry", "_bulk_jobs", "_bulk_rows", "_trigger_wait", "_automations", "_auto_runs",
  "_ai_cells", "_ai_queue", "_ai_batches", "_comments", "_activity",
];
const limit = 4 * 1024 * 1024;
const encoder = new TextEncoder();
export const section = z.strictObject({
  name: z.string(), columns: z.array(z.string()), sequence: z.int().nonnegative().nullable(),
  rows: z.array(z.array(z.union([z.string(), z.int(), z.null()]))),
});
const manifest = z.strictObject({
  version: z.literal(1), storageVersion: z.literal(STORAGE_VERSION), keyId: z.string().min(1).max(128),
  baseId: z.string().regex(/^[A-Za-z0-9_-]+$/), capturedAt: z.int().positive(),
  checksum: z.string().length(64), sections: z.array(section),
});
type Section = z.infer<typeof section>;

// Format 1 hashes rows before sequence, regardless of the schema's property order.
function serializeSections(sections: Section[]) {
  return JSON.stringify(sections.map(({ name, columns, rows, sequence }) => ({ name, columns, rows, sequence })));
}

function tableNames(s: BaseStore) {
  return s.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name").map(r => r.name);
}

export function columns(s: BaseStore, name: string) {
  return s.all<{ name: string }>(`PRAGMA table_info(${name})`).map(r => r.name);
}

// Derive physical names from the logical catalog. Reject missing and orphaned
// tables, and compare each side of every link with its stored record cells.
function catalog(s: BaseStore) {
  const names = new Set(fixed);
  const tables = new Map<string, string>();
  for (const { id, phys } of s.all<{ id: string; phys: string }>("SELECT id,phys FROM _tables")) {
    if (!/^t_[1-9]\d*$/.test(phys) || names.has(phys)) throw new Error("Invalid record table");
    names.add(phys);
    tables.set(id, phys);
  }
  if (s.one(`SELECT 1 FROM _tables t LEFT JOIN _fields f ON f.id=t.primary_field_id AND f.table_id=t.id WHERE f.id IS NULL
    UNION ALL SELECT 1 FROM _fields f LEFT JOIN _tables t ON t.id=f.table_id WHERE t.id IS NULL
    UNION ALL SELECT 1 FROM _views v LEFT JOIN _tables t ON t.id=v.table_id WHERE t.id IS NULL
    UNION ALL SELECT 1 FROM _keys k LEFT JOIN _fields f ON f.id=k.field_id WHERE f.id IS NULL LIMIT 1`)) throw new Error("Broken base catalog reference");
  for (const { field_id } of s.all<{ field_id: string }>("SELECT field_id FROM _keys")) {
    if (!isSafeId(field_id)) throw new Error("Invalid match field");
    names.add(keyTableOf(field_id));
  }
  const links = s.all<{ id: string; table_id: string; options: string }>("SELECT id,table_id,options FROM _fields WHERE type='link'");
  const byId = new Map(links.map(f => [f.id, { table: f.table_id, ...linkOptions.parse(JSON.parse(f.options)) }]));
  for (const [id, link] of byId) {
    const { linkTable, linkSide, inverseFieldId, linkedTableId } = link;
    const inverse = byId.get(inverseFieldId);
    const other = linkSide === "a" ? "b" : "a";
    if (!inverse || inverse.table !== linkedTableId || inverse.linkTable !== linkTable || inverse.linkSide !== other || inverse.inverseFieldId !== id) {
      throw new Error("Broken inverse link");
    }
    names.add(linkTable);
    const phys = tables.get(link.table)!;
    if (s.one(`WITH cells AS (SELECT r.id AS src,json_extract(j.value,'$.id') AS dst
      FROM ${phys} r,json_each(r.data,?) j), pairs AS (SELECT ${linkSide} AS src,${other} AS dst FROM ${linkTable})
      SELECT 1 FROM (SELECT * FROM cells EXCEPT SELECT * FROM pairs)
      UNION ALL SELECT 1 FROM (SELECT * FROM pairs EXCEPT SELECT * FROM cells) LIMIT 1`, `$.${id}`)) {
      throw new Error("Link cells and pairs disagree");
    }
  }
  const sorted = [...names].sort();
  if (JSON.stringify(sorted) !== JSON.stringify(tableNames(s))) throw new Error("Unexpected or missing base table");
  return sorted;
}

const linkOptions = z.object({
  linkTable: z.string().regex(/^l_[1-9]\d*$/), linkSide: z.enum(["a", "b"]),
  linkedTableId: z.string(), inverseFieldId: z.string(),
});

export function baseCatalog(s: BaseStore, baseId: string) {
  if (s.meta("storageVersion") !== String(STORAGE_VERSION) || s.meta("baseId") !== baseId) throw new Error("Wrong base or storage version");
  if (s.one("SELECT 1 FROM _jobs WHERE kind='airtable' LIMIT 1")) throw new Error("Finish the Airtable import before capture");
  return catalog(s);
}

export function baseProjection(name: string, fields: string[], exporting: boolean) {
  return exporting && name === "_bulk_jobs" ? fields.map(f => f === "session" ? "'' AS session" : f).join(",") : "*";
}

export function baseValues(name: string, fields: string[], row: Record<string, SqlStorageValue>, capturedAt: number, exporting: boolean) {
  if (exporting && name === "_bulk_jobs" && row.status === "queued") {
    Object.assign(row, { status: "denied", error: "Session expired during recovery", finished: capturedAt, retryAt: 0 });
  }
  return section.shape.rows.element.parse(fields.map(f => row[f]));
}

function capture(s: BaseStore, baseId: string, capturedAt: number, exporting: boolean): Section[] {
  const sequences = new Map(s.all<{ name: string; seq: number }>("SELECT name,seq FROM sqlite_sequence").map(r => [r.name, r.seq]));
  let remaining = limit;
  return baseCatalog(s, baseId).map(name => {
    const fields = columns(s, name);
    const rows: Section["rows"] = [];
    // A queued bulk edit requires the original live session. Retain progress
    // and the request ID, but never export the credential or resume its writes.
    const projection = baseProjection(name, fields, exporting);
    const where = exporting && name === "_bulk_rows" ? "WHERE 0" : "";
    const order = name.startsWith("l_") ? "a,b" : "rowid";
    for (const row of s.sql.exec(`SELECT ${projection} FROM ${name} ${where} ORDER BY ${order}`)) {
      const values = baseValues(name, fields, row, capturedAt, exporting);
      remaining -= encoder.encode(JSON.stringify(values)).length;
      if (remaining < 0) throw new Error("Base archive exceeds 4 MiB");
      rows.push(values);
    }
    return { name, columns: fields, rows, sequence: sequences.get(name) ?? null };
  });
}

/** Run in a quiescent BaseDO. All SQLite reads finish before the first await. */
export async function exportBase(s: BaseStore, baseId: string, keys: RecoveryKeys, capturedAt = Date.now()) {
  const sections = capture(s, baseId, capturedAt, true);
  const checksum = await sha256(encoder.encode(serializeSections(sections)));
  const data = manifest.parse({ version: 1, storageVersion: STORAGE_VERSION, keyId: keys.keyId, baseId, capturedAt, checksum, sections });
  const bytes = encoder.encode(JSON.stringify(data));
  if (bytes.length > limit) throw new Error("Base archive exceeds 4 MiB");
  return seal(keys.archiveKey, `rowflare:base:1:${baseId}`, bytes);
}

export function load(s: BaseStore, part: Section, first = true) {
  const { name, rows, sequence } = part;
  if (!fixed.includes(name)) {
    if (first) createPhysicalTable(s.sql, name);
    else if (!/^(?:[tl]_[1-9]\d*|k_[A-Za-z0-9_]{3,40})$/.test(name)) throw new Error("Invalid physical table");
  }
  const fields = columns(s, name);
  if (JSON.stringify(fields) !== JSON.stringify(part.columns)) throw new Error("Base columns do not match");
  const insert = `INSERT INTO ${name} VALUES (${fields.map(() => "?").join(",")})`;
  // SQLite otherwise reuses IDs when the highest row was deleted. Seed the
  // counter through a normal insert, not a write to an internal SQLite table.
  if (first && sequence !== null) {
    if (fields[0] !== "id" || sequence < 1) throw new Error("Invalid base sequence");
    s.sql.exec(insert, sequence, ...fields.slice(1).map(() => ""));
    s.sql.exec(`DELETE FROM ${name} WHERE id=?`, sequence);
  }
  for (const row of rows) s.sql.exec(insert, ...row);
}

export function assertFresh(s: BaseStore) {
  if (s.meta("storageVersion") !== String(STORAGE_VERSION) || tableNames(s).some(name => !fixed.includes(name)) || s.one("SELECT 1 FROM sqlite_sequence LIMIT 1")) {
    throw new Error("Recovery target is not fresh");
  }
  for (const name of fixed) {
    const where = name === "_meta" ? "WHERE k <> 'storageVersion'" : "";
    if (s.one(`SELECT 1 FROM ${name} ${where} LIMIT 1`)) throw new Error("Recovery target is not empty");
  }
}

/** Restore only into a fresh, isolated BaseDO. Do not enqueue alarms or fire hooks. */
export async function restoreBase(s: BaseStore, baseId: string, bytes: Uint8Array, keys: RecoveryKeys) {
  if (bytes.length <= 28 || bytes.length > limit + 28) throw new Error("Invalid base archive size");
  const plain = await unseal(keys.archiveKey, `rowflare:base:1:${baseId}`, bytes);
  const data = manifest.parse(JSON.parse(new TextDecoder().decode(plain)));
  const expected = serializeSections(data.sections);
  if (data.baseId !== baseId || data.keyId !== keys.keyId || await sha256(encoder.encode(expected)) !== data.checksum) throw new Error("Base manifest mismatch");
  if (await s.storage.getAlarm() !== null) throw new Error("Recovery target has an alarm");
  s.storage.transactionSync(() => {
    assertFresh(s);
    s.sql.exec("DELETE FROM _meta");
    for (const part of data.sections) load(s, part);
    if (s.one("SELECT 1 FROM _bulk_jobs WHERE session<>'' OR status='queued' LIMIT 1")) throw new Error("Unsafe bulk job");
    if (serializeSections(capture(s, baseId, data.capturedAt, false)) !== expected) throw new Error("Base readback mismatch");
  });
  s.invalidate();
  const { sections, ...report } = data;
  return { ...report, counts: Object.fromEntries(sections.map(t => [t.name, t.rows.length])) };
}
