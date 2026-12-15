// Record shape and name resolution shared by the REST API and the MCP server.
import { failure, type LimitInfo } from "./hosting";
import type { Attachment, Field, LinkValue, Member, PathCellInfo, Row, Schema, Table } from "../shared/types";
import { COMPUTED_TYPES } from "../shared/types";
import type { QueryInput } from "./base/store";
import { observeQuery } from "./telemetry";
import { baseAccess, HttpError, workspaceMembers, type AppContext, type BaseAccess } from "./access";
import type { MutationResult } from "./base/store";

export interface ApiRecord {
  id: number;
  createdTime: string;
  fields: Record<string, unknown>;
  /** Path lookup cells that list only part of their records: the full count, and whether a limit cut the search short. */
  paths?: Record<string, PathCellInfo>;
  /** For fields set to match another table: ids of the records with the same value (at most 100). */
  matches?: Record<string, number[]>;
}

export interface TableCtx {
  a: BaseAccess;
  schema: Schema;
  table: Table;
  fields: Field[];
  members: Map<string, Member>;
  origin: string;
}

export function tableOf(schema: Schema, idOrName: string): Table {
  const decoded = decodeURIComponent(idOrName);
  const t = schema.tables.find(t => t.id === decoded) ?? schema.tables.find(t => t.name === decoded) ?? schema.tables.find(t => t.name.toLowerCase() === decoded.toLowerCase());
  if (!t) throw new HttpError(404, `Table ${decoded} not found`);
  return t;
}

export function fieldsOf(schema: Schema, tableId: string): Field[] {
  return schema.fields.filter(f => f.tableId === tableId);
}

export function resolveField(fields: Field[], key: string): Field | undefined {
  return fields.find(f => f.id === key) ?? fields.find(f => f.name === key) ?? fields.find(f => f.name.toLowerCase() === key.toLowerCase());
}

/** Like resolveField, but fails with the list of valid names so a caller (or a model) can correct itself. */
export function fieldOf(fields: Field[], key: string, tableName: string): Field {
  const f = resolveField(fields, key);
  if (!f) throw new HttpError(422, `Unknown field "${key}" in table ${tableName}. Fields: ${fields.map(f => f.name).join(", ")}`);
  return f;
}

export function outValue(f: Field, row: Row, members: Map<string, Member>, origin: string): unknown {
  const v = f.type === "createdTime" ? row.createdAt : f.type === "modifiedTime" ? row.updatedAt : f.type === "autonumber" ? row.id : row.cells[f.id];
  if (v === undefined || v === null) return undefined;
  switch (f.type) {
    case "singleSelect":
      return f.options.choices?.find(c => c.id === v)?.name;
    case "multiSelect":
      return (v as string[]).map(id => f.options.choices?.find(c => c.id === id)?.name).filter(Boolean);
    case "link":
    case "pathLookup":
      return (v as LinkValue[]).map(x => x.id);
    case "attachment":
      return (v as Attachment[]).map(a => ({ id: a.id, filename: a.name, size: a.size, type: a.type, url: `${origin}/api/files/${a.key.split("/").map(encodeURIComponent).join("/")}` }));
    case "user": {
      const one = (id: string) => ({ id, email: members.get(id)?.email, name: members.get(id)?.name });
      return Array.isArray(v) ? v.map(one) : one(String(v));
    }
    case "createdTime":
    case "modifiedTime":
      return new Date(v as number).toISOString();
    default:
      return v;
  }
}

export function toRecord(row: Row, fields: Field[], members: Map<string, Member>, origin: string, byId: boolean, only?: Set<string>): ApiRecord {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (only && !only.has(f.id)) continue;
    const v = outValue(f, row, members, origin);
    if (v !== undefined) out[byId ? f.id : f.name] = v;
  }
  const rec: ApiRecord = { id: row.id, createdTime: new Date(row.createdAt).toISOString(), fields: out };
  for (const f of fields) {
    const info = row.paths?.[f.id];
    if (info && !(only && !only.has(f.id))) (rec.paths ??= {})[byId ? f.id : f.name] = info;
    const m = row.matches?.[f.id];
    if (m && !(only && !only.has(f.id))) (rec.matches ??= {})[byId ? f.id : f.name] = m.map(x => x.id);
  }
  return rec;
}

export function inCells(fields: Field[], input: Record<string, unknown> | undefined, replace = false): Record<string, unknown> {
  const cells: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const f = resolveField(fields, k);
    if (!f) throw new HttpError(422, `Unknown field name: "${k}"`);
    if (COMPUTED_TYPES.has(f.type)) throw new HttpError(422, `Field "${f.name}" cannot accept a value because the field is computed`);
    cells[f.id] = f.type === "user" && typeof v === "object" && v !== null && !Array.isArray(v) ? (v as { id?: string; email?: string }).id ?? (v as { email?: string }).email : v;
  }
  if (replace) for (const f of fields) if (!COMPUTED_TYPES.has(f.type) && !(f.id in cells)) cells[f.id] = null;
  return cells;
}

export function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: string; status?: number; limit?: LimitInfo }): T {
  if (!r.ok) throw r.limit ? failure(r, 422) : new HttpError(422, r.error);
  return r.value;
}

/** Typecast can add select options during a write; format results with the schema the write returned. */
export function fieldsAfter(t: TableCtx, res: MutationResult): Field[] {
  return res.schema ? fieldsOf(res.schema, t.table.id) : t.fields;
}

export async function loadTable(c: AppContext, baseId: string, tableKey: string, need: "read" | "write" | "schema"): Promise<TableCtx> {
  const a = await baseAccess(c, baseId, need);
  const schema = await a.stub.schema();
  const table = tableOf(schema, tableKey);
  const fields = fieldsOf(schema, table.id);
  const members = new Map((await workspaceMembers(c.env, a.base.workspace_id)).map(m => [m.id, m]));
  return { a, schema, table, fields, members, origin: new URL(c.req.url).origin };
}

export async function recordPage(c: AppContext, t: TableCtx, q: QueryInput, formula?: string) {
  return observeQuery(c, formula ? "formula" : "records", () => fetchPage(t, q, formula));
}

async function fetchPage(t: TableCtx, q: QueryInput, formula?: string) {
  if (formula) {
    const names = Array.from(t.members, ([id, m]): [string, string] => [id, m.name]);
    return unwrap(await t.a.stub.formulaPage(t.table.id, q, formula, names));
  }
  return unwrap(await t.a.stub.query(t.table.id, q, JSON.stringify([t.a.user.id, t.a.role, t.a.restricted])));
}
