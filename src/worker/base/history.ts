import type { Cells } from "../../shared/types";

const RETAINED_EVENTS = 1024;
const RESTORE_MS = 30 * 86400000;
const columns = ["revision INTEGER NOT NULL DEFAULT 0", "versions TEXT NOT NULL DEFAULT '{}'"];
export const revisionColumns = columns.join(", ");
/** The base storage layout this code writes; recovery archives must match it. */
export const STORAGE_VERSION = 3;

// Each step and its checkpoint commit together. Existing rows use SQLite's column
// defaults without a backfill. The schema version here is independent of view edits.
export function migrateHistory(storage: DurableObjectStorage) {
  const sql = storage.sql;
  const version = Number(sql.exec("SELECT v FROM _meta WHERE k='storageVersion'").toArray()[0]?.v ?? 0);
  if (![0, 1, 2, 3].includes(version)) throw new Error("Unsupported base storage version");
  if (version < 1) storage.transactionSync(() => {
    sql.exec("CREATE TABLE _changes (seq INTEGER PRIMARY KEY, tables TEXT NOT NULL)");
    sql.exec(`CREATE TABLE _deleted (table_id TEXT, id INTEGER, revision INTEGER NOT NULL, expires INTEGER NOT NULL,
      ord TEXT NOT NULL, created_at INTEGER NOT NULL, created_by TEXT, data TEXT NOT NULL, files TEXT NOT NULL, PRIMARY KEY(table_id,id))`);
    sql.exec("CREATE INDEX _deleted_expiry ON _deleted(expires)");
    sql.exec("INSERT OR REPLACE INTO _meta VALUES ('storageVersion','1')");
  });
  if (version < 2) {
    for (const { phys } of sql.exec("SELECT phys FROM _tables").toArray()) {
      // A previous invocation may have finished some tables before eviction.
      const existing = new Set(sql.exec(`PRAGMA table_info(${phys})`).toArray().map(c => c.name));
      const missing = columns.filter(column => !existing.has(column.split(" ")[0]));
      if (!missing.length) continue;
      storage.transactionSync(() => {
        for (const column of missing) sql.exec(`ALTER TABLE ${phys} ADD COLUMN ${column}`);
      });
    }
    sql.exec("UPDATE _meta SET v='2' WHERE k='storageVersion'");
  }
  // Record comments and per-record activity. Both are keyed by table and record ID, which
  // AUTOINCREMENT never reuses, so they survive a delete and restore of the same record.
  if (version < 3) storage.transactionSync(() => {
    sql.exec(`CREATE TABLE IF NOT EXISTS _comments (id INTEGER PRIMARY KEY AUTOINCREMENT, table_id TEXT NOT NULL, row_id INTEGER NOT NULL,
      parent_id INTEGER, author TEXT NOT NULL, author_name TEXT NOT NULL, body TEXT NOT NULL, mentions TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER)`);
    sql.exec("CREATE INDEX IF NOT EXISTS _comments_record ON _comments(table_id, row_id, id)");
    sql.exec(`CREATE TABLE IF NOT EXISTS _activity (id INTEGER PRIMARY KEY, table_id TEXT NOT NULL, row_id INTEGER NOT NULL, seq INTEGER NOT NULL,
      at INTEGER NOT NULL, actor TEXT NOT NULL, actor_name TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, fields TEXT)`);
    sql.exec("CREATE INDEX IF NOT EXISTS _activity_record ON _activity(table_id, row_id, id)");
    sql.exec("CREATE INDEX IF NOT EXISTS _activity_age ON _activity(at)");
    sql.exec("UPDATE _meta SET v='3' WHERE k='storageVersion'");
  });
}

interface Versioned {
  revision: number;
  versions: Record<string, number>;
}

export class RecordConflict extends Error {
  constructor(readonly tableId: string, readonly id: number, readonly revision: number | null, readonly fields: string[] = []) {
    super("This record changed. Review the latest values and try again.");
  }
}

// A row's birth revision rejects edits against an earlier incarnation of its id.
// Keep clocks even for cleared cells so changing a value back cannot fool undo.
export function checkRevision(tableId: string, id: number, row: Versioned | undefined, expected: number, fields?: string[]) {
  if (!row || !Number.isSafeInteger(expected) || expected < (row.versions.birth ?? 0) || expected > row.revision) {
    throw new RecordConflict(tableId, id, row?.revision ?? null);
  }
  if (expected === row.revision) return;
  if (!fields) throw new RecordConflict(tableId, id, row.revision);
  const conflicts = fields.filter(f => row.versions[f] > expected);
  if (conflicts.length) throw new RecordConflict(tableId, id, row.revision, conflicts);
}

interface StoredRow extends Versioned {
  id: number;
  ord: string;
  created_at: number;
  created_by: string | null;
  updated_at: number;
  updated_by: string | null;
  data: Cells;
  orig?: { data: string };
}

export class RecordHistory {
  constructor(private sql: SqlStorage) {}

  get head() {
    return Number(this.sql.exec("SELECT max(seq) AS seq FROM _changes").toArray()[0].seq ?? 0);
  }

  save(phys: string, row: StoredRow, fields: Set<string> | undefined, seq: number) {
    row.revision = seq;
    if (!row.orig) row.versions.birth = seq;
    for (const field of fields ?? []) row.versions[field] = seq;
    this.sql.exec(`UPDATE ${phys} SET data=?, updated_at=?, updated_by=?, revision=?, versions=? WHERE id=?`,
      JSON.stringify(row.data), row.updated_at, row.updated_by, seq, JSON.stringify(row.versions), row.id);
  }

  append(seq: number, tables: Iterable<string>) {
    this.sql.exec("INSERT INTO _changes VALUES (?,?)", seq, JSON.stringify([...new Set(tables)]));
    if (seq > RETAINED_EVENTS) this.sql.exec("DELETE FROM _changes WHERE seq <= ?", seq - RETAINED_EVENTS);
  }

  // Replay ordered invalidations, never historical cell contents or credentials.
  resume(after: number, sameAuthority: boolean) {
    const seq = this.head;
    const reset = { seq, reset: true, tables: [] as string[] };
    if (!sameAuthority || !Number.isSafeInteger(after) || after < 0 || after > seq || seq - after > RETAINED_EVENTS) return reset;
    const tables = new Set<string>();
    for (const event of this.sql.exec("SELECT seq,tables FROM _changes WHERE seq > ? ORDER BY seq", after)) {
      after++;
      if (event.seq !== after) return reset;
      for (const id of JSON.parse(String(event.tables))) tables.add(id);
    }
    return after === seq ? { seq, reset: false, tables: [...tables] } : reset;
  }

  archive(tableId: string, row: StoredRow, attachments: string[]) {
    const files = attachments.flatMap(id => {
      const cell = row.data[id];
      return Array.isArray(cell) ? cell.flatMap(file => typeof file?.key === "string" ? [file.key] : []) : [];
    });
    this.sql.exec("INSERT INTO _deleted VALUES (?,?,?,?,?,?,?,?,?)", tableId, row.id, row.revision, Date.now() + RESTORE_MS,
      row.ord, row.created_at, row.created_by, row.orig!.data, JSON.stringify(files));
  }

  restore(tableId: string, id: number, revision: number) {
    const row = this.sql.exec("DELETE FROM _deleted WHERE table_id=? AND id=? AND revision=? AND expires>? RETURNING *",
      tableId, id, revision, Date.now()).toArray()[0];
    if (!row) throw new RecordConflict(tableId, id, null);
    return { id, ord: String(row.ord), createdAt: Number(row.created_at), createdBy: row.created_by as string | null, cells: JSON.parse(String(row.data)) as Cells };
  }

  protectedFiles(now: number) {
    this.sql.exec("DELETE FROM _deleted WHERE expires <= ?", now);
    return new Set(this.sql.exec(`SELECT DISTINCT j.value AS k FROM _deleted, json_each(files) j`).toArray().map(r => String(r.k)));
  }
}
