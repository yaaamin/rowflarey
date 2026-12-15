import { readable, type TableGrant } from "../../shared/reader";
import type { BaseStore } from "./store";
export type { TableGrant } from "../../shared/reader";

// Never serialize a full Row, a decorated cell, or the schema for a limited reader.
export function readerPage(store: BaseStore, version: number, grants: TableGrant[], tableId: string, after: number) {
  if (Number(store.meta("version") ?? "1") !== version || store.computing()) return null;
  const grant = grants.find(g => g.tableId === tableId);
  if (!grant || !store.maybeTable(tableId)) return null;
  const fields = store.fieldsOf(tableId).filter(f => grant.fieldIds.includes(f.id) && readable(f)).map(({ id, name }) => ({ id, name }));
  if (fields.length !== grant.fieldIds.length) return null;
  const tables = grants.map(g => ({ id: g.tableId, name: store.table(g.tableId).name }));
  const allowed = grant.recordIds === "all" ? "" : "AND id IN (SELECT value FROM json_each(?))";
  const args = grant.recordIds === "all" ? [] : [JSON.stringify(grant.recordIds)];
  const ids = store.all<{ id: number }>(`SELECT id FROM ${store.table(tableId).phys} WHERE id > ? ${allowed} ORDER BY id LIMIT 51`, after, ...args);
  const rows = store.getRows(tableId, ids.slice(0, 50).map(r => r.id), { paths: false }).map(row => ({
    id: row.id,
    cells: Object.fromEntries(fields.map(f => {
      const value = row.cells[f.id];
      return [f.id, typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null];
    })),
  }));
  return { tables, tableId, fields, rows, next: ids.length > 50 ? ids[49].id : null };
}
