import { COMPUTED_TYPES, type Cells, type Field } from "../../shared/types";

/** How long field changes stay in a record's activity. */
export const ACTIVITY_MS = 90 * 86_400_000;
const PAGE = 50;
const TEXT_LIMIT = 1000;
const LIST_LIMIT = 20;
const VALUE_BYTES = 4000;

/**
 * Where a change came from. People's edits are "user"; the rest are labelled in the activity feed.
 * "undo" is a label the client asks for, never an authorization decision.
 */
export type ActivitySource = "user" | "undo" | "bulk" | "import" | "automation" | "ai" | "service" | "form" | "system";
export type ActivityKind = "create" | "restore" | "update" | "delete";
export interface ActivityChange {
  from: unknown;
  to: unknown;
}
export interface ActivityEntry {
  id: number;
  seq: number;
  at: number;
  actor: string;
  actorName: string;
  source: ActivitySource;
  kind: ActivityKind;
  /** Field changes by field ID, for updates. A field deleted since then has no entry in the schema. */
  fields?: Record<string, ActivityChange>;
}

export function activitySource(actor: { userId: string; name: string }, explicit: ActivitySource | undefined, noTriggers: boolean): ActivitySource {
  if (explicit) return explicit;
  if (actor.userId === "") return actor.name === "Form" ? "form" : "system";
  if (actor.userId === "ai") return "ai";
  if (actor.userId.startsWith("auto:")) return "automation";
  if (actor.userId.startsWith("svc_")) return "service";
  return noTriggers ? "import" : "user";
}

const clip = (s: string) => (s.length > TEXT_LIMIT ? `${s.slice(0, TEXT_LIMIT)}…` : s);

/** A bounded copy of a cell for the activity log: link titles and file names, never file keys or whole documents. */
export function summarize(field: Field, value: unknown): unknown {
  if (value === undefined || value === null || value === "") return null;
  if (Array.isArray(value) && (field.type === "link" || field.type === "attachment")) {
    const items = value.slice(0, LIST_LIMIT).map(v => (field.type === "link" ? { id: v?.id, t: typeof v?.t === "string" ? clip(v.t) : "" } : { name: typeof v?.name === "string" ? clip(v.name) : "File" }));
    return value.length > LIST_LIMIT ? { items, more: value.length - LIST_LIMIT } : items;
  }
  if (typeof value === "string") return clip(value);
  const json = JSON.stringify(value);
  return json.length > VALUE_BYTES ? { truncated: true } : value;
}

const linkIds = (v: unknown) => JSON.stringify(Array.isArray(v) ? v.map(x => x?.id).sort() : []);

/** Changes worth showing: stored fields only, and links only when the linked records differ (not their titles). */
export function fieldChanges(fields: ReadonlyMap<string, Field>, changed: Iterable<string>, before: Cells, after: Cells): Record<string, ActivityChange> | null {
  const out: Record<string, ActivityChange> = {};
  for (const id of changed) {
    const f = fields.get(id);
    if (!f || COMPUTED_TYPES.has(f.type)) continue;
    if (f.type === "link" && linkIds(before[id]) === linkIds(after[id])) continue;
    out[id] = { from: summarize(f, before[id]), to: summarize(f, after[id]) };
  }
  return Object.keys(out).length ? out : null;
}

export class RecordActivity {
  constructor(private sql: SqlStorage) {}

  add(tableId: string, rowId: number, seq: number, at: number, actor: { userId: string; name: string }, source: ActivitySource, kind: ActivityKind, fields?: Record<string, ActivityChange> | null) {
    this.sql.exec("INSERT INTO _activity (table_id,row_id,seq,at,actor,actor_name,source,kind,fields) VALUES (?,?,?,?,?,?,?,?,?)",
      tableId, rowId, seq, at, actor.userId, actor.name, source, kind, fields ? JSON.stringify(fields) : null);
  }

  /** Newest first. Pass the last entry's id as `before` for the next page. */
  list(tableId: string, rowId: number, before?: number, limit = PAGE): { entries: ActivityEntry[]; next: number | null } {
    const n = Math.min(Math.max(1, limit), PAGE);
    const rows = this.sql.exec(`SELECT * FROM _activity WHERE table_id=? AND row_id=? ${before ? "AND id<?" : ""} ORDER BY id DESC LIMIT ?`,
      ...(before ? [tableId, rowId, before, n + 1] : [tableId, rowId, n + 1])).toArray();
    const entries = rows.slice(0, n).map(r => ({
      id: Number(r.id), seq: Number(r.seq), at: Number(r.at), actor: String(r.actor), actorName: String(r.actor_name),
      source: r.source as ActivitySource, kind: r.kind as ActivityKind,
      ...(r.fields ? { fields: JSON.parse(String(r.fields)) as Record<string, ActivityChange> } : {}),
    }));
    return { entries, next: rows.length > n ? entries[entries.length - 1].id : null };
  }

  /** Drops entries older than the retention window, and comments of records whose restore window has closed. */
  expire(now: number) {
    this.sql.exec("DELETE FROM _activity WHERE at <= ?", now - ACTIVITY_MS);
    this.sql.exec("DELETE FROM _comments WHERE EXISTS (SELECT 1 FROM _deleted d WHERE d.table_id=_comments.table_id AND d.id=_comments.row_id AND d.expires <= ?)", now);
  }

  dropTable(tableId: string) {
    this.sql.exec("DELETE FROM _activity WHERE table_id=?", tableId);
    this.sql.exec("DELETE FROM _comments WHERE table_id=?", tableId);
  }
}
