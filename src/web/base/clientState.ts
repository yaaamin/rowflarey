import { QueryClient } from "@tanstack/query-core";
import type { Cells, Row } from "../../shared/types";
import { api, type BaseInfo } from "../api";

// Each open base owns its own query client. Never reuse data across sessions.
export class BaseMetadata {
  private queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, networkMode: "always" } } });

  load(id: string) {
    return this.queries.fetchQuery({
      queryKey: ["base", id],
      queryFn: ({ signal }) => api<BaseInfo>("GET", `/api/bases/${id}`, undefined, { signal }),
    });
  }

  save(info: BaseInfo) {
    return this.queries.setQueryData<BaseInfo>(["base", info.base.id], info)!;
  }

  clear() { this.queries.clear(); }
}

export class Channel {
  private listeners = new Set<() => void>();
  private version = 0;
  snapshot = () => this.version;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  notify() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}

export const WINDOW_ROWS = 200;
const encoder = new TextEncoder();

// The view owns ordering and cursors. Windows own only the loaded row payloads.
export class RecordWindows {
  private windows = new Set<{ table: string; rows: Map<number, number> }>();
  private index = new Map<Row, { table: string; rows: Map<number, number> }>();
  private tables = new Map<string, Map<number, Row>>();
  private bytes = 0;
  constructor(private readonly budget = 16 * 1024 * 1024, private readonly capacity = 10) {}

  stats() { return { windows: this.windows.size, rows: this.index.size, bytes: this.bytes }; }
  keys() { return this.tables.keys(); }
  get(table: string) { return this.tables.get(table); }
  cache(table: string) {
    let rows = this.tables.get(table);
    if (!rows) this.tables.set(table, rows = new Map());
    return rows;
  }
  read(table: string, id: number) {
    const row = this.get(table)?.get(id);
    const window = row && this.index.get(row);
    if (window) {
      this.windows.delete(window);
      this.windows.add(window);
    }
    return row;
  }
  remove(table: string, id: number) {
    const row = this.get(table)?.get(id);
    if (!row) return;
    const window = this.index.get(row)!;
    this.bytes -= window.rows.get(id)!;
    window.rows.delete(id);
    if (!window.rows.size) this.windows.delete(window);
    this.index.delete(row);
    this.get(table)!.delete(id);
  }
  put(table: string, rows: Row[]) {
    const cache = this.cache(table);
    for (const row of rows) {
      if ((cache.get(row.id)?.revision ?? -1) > (row.revision ?? -1)) continue;
      this.remove(table, row.id);
      let window = [...this.windows].reverse().find(w => w.table === table && w.rows.size < WINDOW_ROWS);
      if (!window) window = { table, rows: new Map() };
      this.windows.delete(window);
      this.windows.add(window);
      const size = encoder.encode(JSON.stringify(row)).byteLength;
      this.bytes += size;
      window.rows.set(row.id, size);
      this.index.set(row, window);
      cache.set(row.id, row);
      // Keep a single oversized record readable, but never retain other rows with it.
      while (this.windows.size > this.capacity || (this.bytes > this.budget && this.index.size > 1)) {
        const oldest = this.windows.values().next().value!;
        this.remove(oldest.table, oldest.rows.keys().next().value!);
      }
    }
  }
  delete(table: string) {
    for (const id of this.get(table)?.keys() ?? []) this.remove(table, id);
    this.tables.delete(table);
  }
  clear() {
    this.tables.clear();
    this.windows.clear();
    this.index.clear();
    this.bytes = 0;
  }
}

// Never put optimistic values into revisioned server snapshots.
export class PendingEdits extends Channel {
  private edits = new Map<symbol, { table: string; cells: Map<number, Cells> }>();
  begin(table: string, updates: { id: number; cells: Cells }[]) {
    const key = Symbol();
    const cells = new Map<number, Cells>();
    for (const u of updates) cells.set(u.id, { ...cells.get(u.id), ...u.cells });
    this.edits.set(key, { table, cells });
    this.notify();
    return () => { if (this.edits.delete(key)) this.notify(); };
  }
  get size() { return this.edits.size; }
  clear() { this.edits.clear(); this.notify(); }
  overlay(table: string, row: Row) {
    let result = row;
    for (const edit of this.edits.values()) {
      const patch = edit.table === table && edit.cells.get(row.id);
      if (!patch) continue;
      const cells = { ...result.cells };
      for (const [key, value] of Object.entries(patch)) {
        if (value == null || value === "" || (Array.isArray(value) && !value.length)) delete cells[key];
        else cells[key] = value;
      }
      result = { ...row, cells };
    }
    return result;
  }
}

export interface UndoEntry {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

export class EditHistory extends Channel {
  private past: UndoEntry[] = [];
  private future: UndoEntry[] = [];
  private busy = false;
  get canUndo() { return !this.busy && !!this.past.length; }
  get canRedo() { return !this.busy && !!this.future.length; }
  push(entry: UndoEntry) {
    this.past.push(entry);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.notify();
  }
  clear() {
    this.past = [];
    this.future = [];
    this.notify();
  }
  async run(direction: "undo" | "redo") {
    if (this.busy) return;
    const [source, target] = direction === "undo" ? [this.past, this.future] : [this.future, this.past];
    const entry = source.pop();
    if (!entry) return;
    this.busy = true;
    this.notify();
    try {
      await entry[direction]();
      target.push(entry);
    } finally {
      this.busy = false;
      this.notify();
    }
  }
}
