// Display rows for a grouped grid: group header rows interleaved with record rows, with collapsing.
// The server orders ids by the group fields, so every group is one consecutive run.
import type { Field, SummaryFn } from "../../shared/types";
import { COMPUTED_TYPES, groupsByDay, isDateField, isNumberField } from "../../shared/types";
import { displayCell } from "../../shared/cells";

export type GroupKey = string | null;

export interface HeaderRow {
  kind: "header";
  level: number;
  keys: GroupKey[];
  path: string;
  count: number;
}

export interface GroupRun { keys: GroupKey[]; count: number }

type Span = { y: number; offset: number; path: string; header?: HeaderRow };

export const pathOf = (keys: GroupKey[]): string => JSON.stringify(keys);

/** One span per visible header or leaf run, never one entry per record. */
export function gridLayout(total: number, outline: GroupRun[] | undefined, collapsed: ReadonlySet<string>) {
  const spans: Span[] = [];
  const paths = new Map<string, HeaderRow>();
  let length = 0, offset = 0;
  for (const { keys, count } of outline ?? [{ keys: [], count: total }]) {
    let visible = true, path = "";
    for (let level = 0; level < keys.length; level++) {
      const prefix = keys.slice(0, level + 1);
      path = pathOf(prefix);
      let header = paths.get(path);
      if (!header) {
        header = { kind: "header", level, keys: prefix, path, count: 0 };
        paths.set(path, header);
        if (visible) spans.push({ y: length++, offset, path, header });
      }
      header.count += count;
      if (collapsed.has(path)) visible = false;
    }
    if (visible && count) {
      spans.push({ y: length, offset, path });
      length += count;
    }
    offset += count;
  }
  function at(y: number) {
    if (y < 0 || y >= length) return;
    let lo = 0, hi = spans.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (spans[mid].y <= y) lo = mid;
      else hi = mid;
    }
    return spans[lo];
  }
  function position(y: number) {
    const s = at(y);
    if (s && !s.header) return s.offset + y - s.y;
  }
  function offsets(start: number, end: number, max = Infinity) {
    const result: number[] = [];
    for (let y = Math.max(0, start); y < Math.min(length, end) && result.length < max; y++) {
      const index = position(y);
      if (index !== undefined) result.push(index);
    }
    return result;
  }
  function displayIndex(index: number) {
    let lo = 0, hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (spans[mid].offset <= index) lo = mid + 1;
      else hi = mid;
    }
    const span = spans[lo - 1];
    if (!span || index >= total) return -1;
    return span.header ? span.y : span.y + index - span.offset;
  }
  return { length, paths, at, position, offsets, displayIndex };
}

const NUMERIC_TYPES = new Set(["number", "autonumber"]);

function parseKey(f: Field, key: string): unknown {
  if (key.startsWith("[") || key.startsWith("{")) {
    try {
      return JSON.parse(key);
    } catch {
      return key;
    }
  }
  if (NUMERIC_TYPES.has(f.type) || ((f.type === "formula" || f.type === "rollup") && f.options.resultType === "number")) return Number(key);
  return key;
}

export function headerLabel(f: Field | undefined, key: GroupKey, userName: (id: string) => string): string {
  if (key === null) return "(Empty)";
  if (!f) return key;
  if (f.type === "checkbox") return key === "1" || key === "true" ? "Checked" : "Unchecked";
  // Values with a time are grouped by day; the key is that day.
  if (groupsByDay(f)) return displayCell({ ...f, type: "date", options: { includeTime: false } }, key, { userName }) || key;
  return displayCell(f, parseKey(f, key), { userName }) || "(Empty)";
}

/** Cells a new record needs so it lands in the group with these keys; computed fields are skipped. */
export function groupCells(fields: (Field | undefined)[], keys: GroupKey[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  keys.forEach((k, i) => {
    const f = fields[i];
    if (!f || k === null || COMPUTED_TYPES.has(f.type)) return;
    out[f.id] = f.type === "checkbox" ? k === "1" || k === "true" : groupsByDay(f) ? k : parseKey(f, k);
  });
  return out;
}

export const SUMMARY_LABELS: Record<SummaryFn, string> = { sum: "Sum", avg: "Average", min: "Min", max: "Max", countFilled: "Filled", countUnique: "Unique" };

export function summaryText(f: Field, fn: SummaryFn, value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const shown = fn === "countFilled" || fn === "countUnique" ? String(value) : displayCell(f, value, {});
  return `${SUMMARY_LABELS[fn]} ${shown}`;
}

/** Summary functions that make sense for a field's type. */
export function summaryOptions(f: Field): SummaryFn[] {
  if (f.type === "pathLookup") return [];
  if (isNumberField(f)) return ["sum", "avg", "min", "max", "countFilled", "countUnique"];
  if (isDateField(f)) return ["min", "max", "countFilled"];
  return ["countFilled", "countUnique"];
}

/** Drops summaries whose field is gone or whose function no longer fits the field's type (it changed since). */
export function validSummaries(fields: Field[], summaries: Record<string, SummaryFn>): Record<string, SummaryFn> {
  const byId = new Map(fields.map(f => [f.id, f]));
  return Object.fromEntries(Object.entries(summaries).filter(([id, fn]) => {
    const f = byId.get(id);
    return !!f && summaryOptions(f).includes(fn);
  }));
}
