// Glide adapter for indexed windows, lazy row loading,
// Excel-compatible copy / paste, fill handle, column and row drag, and collaborator cursors.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CompactSelection,
  DataEditor,
  getCopyBufferContents,
  GridCellKind,
  type DataEditorRef,
  type EditableGridCell,
  type GridCell,
  type GridColumn,
  type GridSelection,
  type Highlight,
  type Item,
  type Rectangle,
  type Theme,
} from "@glideapps/glide-data-grid";
import "@glideapps/glide-data-grid/dist/index.css";
import type { Cells, Field, Row, SummaryFn } from "../../shared/types";
import { aiFieldProblem, type AiProgress, type AiServiceInfo } from "../../shared/ai";
import { pathFieldProblem } from "../../shared/paths";
import { listBaseServices } from "../ai/api";
import { COMPUTED_TYPES } from "../../shared/types";
import { BaseClient, useChannel, useRecords } from "./client";
import { buttonRenderer, chipsRenderer, DEFAULT_WIDTH, groupHeaderRenderer, HEADER_ICONS, MATCH_TEXT, matchMissText, POPOVER_TYPES, rawValue, toGridCell, valueFromCell, type GroupHeaderCell } from "./cells";
import { runButtonField } from "../auto/button";
import { AI_HEADER_ICONS, aiCell, aiRenderer } from "../ai/aiCell";
import type { GridRendererProps } from "./GridView";
import { checkRange, RANGE_LIMIT } from "./gridWindows";
import { groupCells, headerLabel, summaryOptions, summaryText, SUMMARY_LABELS, type HeaderRow } from "./gridGroups";
import { cellText, FieldValueEditor } from "./editors";
import { Icon, Menu, Popover, type MenuItem } from "../ui";
import { matchProblem } from "../../shared/matches";
import { toast, toastError } from "../toast";
import { post } from "../api";

import { useRowHeight } from "./Toolbar";
import { usePalette } from "../preferences";

const ROW_HEIGHTS = { short: 32, medium: 60, tall: 96 } as const;
const HEADER_HEIGHT = 32;

function gridTheme() {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const aiColors = { edited: token("accent-bg"), error: token("danger"), muted: token("muted") };
  const palette: Partial<Theme> = {
    ...theme, accentColor: token("accent"), accentFg: "#fff", accentLight: token("selection"),
    textDark: token("ink"), textMedium: token("ink-2"), textLight: token("muted"),
    textHeader: token("ink"), textHeaderSelected: "#fff", linkColor: token("accent-ink"),
    bgCell: token("panel"), bgCellMedium: token("bg"), bgHeader: token("panel"),
    bgHeaderHasFocus: token("selection"), bgHeaderHovered: token("panel-2"),
    bgIconHeader: token("muted"), fgIconHeader: token("panel"),
    borderColor: token("line"), horizontalBorderColor: token("line"),
  };
  return { palette, aiColors };
}

const theme: Partial<Theme> = {
  headerFontStyle: "500 12.5px",
  baseFontStyle: "13px",
  fontFamily: '"Inter", sans-serif',
  cellHorizontalPadding: 10,
};

let measure: CanvasRenderingContext2D | null | undefined;

/** Width of a text in the grid font (or the header font), to tell a click on the text from one beside it and to size columns. */
function textWidth(text: string, font = `${theme.baseFontStyle} ${theme.fontFamily}`): number {
  if (measure === undefined) measure = document.createElement("canvas").getContext("2d");
  if (!measure) return Infinity;
  measure.font = font;
  return measure.measureText(text).width;
}

const HEADER_FONT = `${theme.headerFontStyle} ${theme.fontFamily}`;
/** Types whose cells are not plain text, so their width stays the type default. */
const UNFITTED: ReadonlySet<Field["type"]> = new Set(["checkbox", "attachment", "longText", "button"]);
const CHIP_TYPES: ReadonlySet<Field["type"]> = new Set(["singleSelect", "multiSelect", "link", "pathLookup", "user"]);
const FIT_MIN = 80;
const FIT_MAX = 260;
/** Rows sampled to size a column. */
const FIT_SAMPLE = 40;

/**
 * Width for a column the user never resized: wide enough for its header (type icon, name and menu
 * button) and for the widest sampled value, so short columns like a SKU do not take a fixed 180px
 * and headers are not cut off.
 */
function fitWidth(f: Field, texts: string[]): number {
  const base = DEFAULT_WIDTH[f.type] ?? 180;
  const header = textWidth(f.name, HEADER_FONT) + 66;
  if (UNFITTED.has(f.type)) return Math.round(Math.min(FIT_MAX, Math.max(base, header)));
  const pad = theme.cellHorizontalPadding! * 2 + 6;
  const content = texts.reduce((w, t) => Math.max(w, textWidth(t) + pad + (CHIP_TYPES.has(f.type) && t ? 20 * (t.split(", ").length) : 0)), 0);
  return Math.round(Math.min(FIT_MAX, Math.max(FIT_MIN, header, content)));
}

function emptySelection(): GridSelection {
  return { rows: CompactSelection.empty(), columns: CompactSelection.empty() };
}

// Glide copies the starting cell into its edit overlay. Keep the revision
// with that draft instead of reading a newer cache entry at commit time.
type DraftCell = EditableGridCell & { sourceId?: number; sourceField?: string; revision?: number };

function draftRevision(cell: DraftCell, id: number, field: string) {
  return cell.sourceId === id && cell.sourceField === field ? cell.revision : undefined;
}

interface PopoverEdit {
  rowId: number;
  initial?: Row;
  field: Field;
  rect: DOMRect;
}

export default function GlideGrid({ client, view, search, handlers, layout, collapsed, setCollapsed, jump, excluded, toggleExcluded }: GridRendererProps) {
  const recordsVersion = useRecords(client, view.tableId, view.id);
  useChannel(client.sync.cursors);
  const ref = useRef<DataEditorRef>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const tableId = view.tableId;
  const state = client.viewState(view.id);
  const grid = state?.grid;
  const idAt = useCallback((y: number) => grid?.peek(layout.position(y)), [grid, layout]);
  const levels = view.config.groups ?? [];
  const grouped = levels.length > 0;
  const total = state?.total ?? state?.ids.length ?? 0;
  const levelFields = levels.map(l => client.field(l.fieldId));
  const fields = client.visibleFields(view);
  const writable = client.writable;
  const [height] = useRowHeight(client, view);
  const rowHeight = ROW_HEIGHTS[height];
  const { palette, aiColors } = usePalette(gridTheme);
  const wrapText = rowHeight > 40;
  const [selection, setSelection] = useState<GridSelection>(emptySelection);
  const [edit, setEdit] = useState<PopoverEdit | null>(null);
  const [menu, setMenu] = useState<{ anchor: DOMRect; items: (MenuItem | "sep")[] } | null>(null);
  const [hoverRow, setHoverRow] = useState<{ row: number; rect: Rectangle } | null>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });

  useEffect(() => {
    setSelection(emptySelection());
    setMenu(null);
  }, [search, collapsed]);
  useEffect(() => {
    // Keep keyboard focus after an edit, but do not transfer a bulk range to a new snapshot.
    setSelection(previous => {
      const current = previous.current;
      if (!current || current.range.width !== 1 || current.range.height !== 1 || current.cell[1] >= layout.length) return emptySelection();
      return { ...emptySelection(), current: { ...current, rangeStack: [] } };
    });
    setMenu(null);
  }, [grid, layout]);
  useEffect(() => {
    if (!jump || jump.y < 0) return;
    const { y } = jump;
    setSelection({ ...emptySelection(), current: { cell: [0, y], range: { x: 0, y, width: 1, height: 1 }, rangeStack: [] } });
    ref.current?.scrollTo(0, y);
    ref.current?.focus();
  }, [jump]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // AI services of the workspace, to show a rejected key or a deleted service in AI column headers.
  const [aiServices, setAiServices] = useState<AiServiceInfo[] | null>(null);
  const hasAi = fields.some(f => f.options.ai);
  useEffect(() => {
    if (hasAi) listBaseServices(client.baseId).then(r => setAiServices(r.services), () => setAiServices(null));
  }, [hasAi, client.baseId]);
  const aiProblem = (f: Field): string | null => {
    if (!f.options.ai) return null;
    const p = aiFieldProblem(f, client.fields(tableId));
    if (p) return p;
    const svc = aiServices?.find(s => s.id === f.options.ai!.serviceId);
    if (aiServices && !svc) return "Its AI service was removed";
    if (svc?.keyRejected) return "The AI service's key was rejected";
    return null;
  };

  const pathProblem = (f: Field): string | null => (f.type === "pathLookup" ? pathFieldProblem(f, client.schema.fields, new Set(client.schema.tables.map(t => t.id))) : null);

  // Fitted widths are measured once per column from the first loaded rows, then kept, so columns
  // do not jump while the user scrolls or edits.
  const fitted = useRef(new Map<string, number>());
  const sampleIds = state?.ids.slice(0, FIT_SAMPLE) ?? [];
  const sampleReady = sampleIds.length ? sampleIds.every(id => client.row(tableId, id)) : !!state && !state.loading;
  const widthOf = (f: Field): number => {
    const saved = view.config.widths?.[f.id];
    if (saved) return saved;
    const key = `${view.id}:${f.id}:${f.name}`;
    let w = fitted.current.get(key);
    if (w === undefined) {
      const texts = sampleIds.map(id => client.row(tableId, id)).map(r => (r ? cellText(f, rawValue(f, r), client.members) : ""));
      w = fitWidth(f, texts);
      if (sampleReady) fitted.current.set(key, w);
    }
    return w;
  };

  const columns: GridColumn[] = useMemo(
    () =>
      fields.map(f => ({
        id: f.id,
        title: f.type === "pathLookup" && pathProblem(f) ? `${f.name} (broken)` : aiTitle(f, client.aiProgress.get(f.id), aiProblem(f)),
        width: widthOf(f),
        icon: f.options.ai ? "ai" : HEADER_ICONS[f.type],
        hasMenu: true,
        themeOverride: COMPUTED_TYPES.has(f.type) ? { bgCell: palette.bgCellMedium } : undefined,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [palette, JSON.stringify(fields.map(f => [f.id, f.name, f.type, f.options.ai ?? null])), JSON.stringify(view.config.widths ?? {}), JSON.stringify([...client.aiProgress.values()]), aiServices, client.schema.version, sampleReady],
  );

  const headerCell = useCallback(
    (h: HeaderRow, col: number): GridCell => {
      if (col === 0) {
        const label = headerLabel(levelFields[h.level], h.keys[h.level] ?? null, id => client.memberName(id));
        // copyData doubles as the accessible text; copying skips header rows (cellsForSelection).
        const count = h.count;
        return { kind: GridCellKind.Custom, allowOverlay: false, readonly: true, copyData: `${label} (${count})`, data: { kind: "rf-group", label, count, level: h.level, collapsed: collapsed.has(h.path) } } as GroupHeaderCell;
      }
      const f = fields[col];
      const fn = f ? view.config.summaries?.[f.id] : undefined;
      const text = f && fn ? summaryText(f, fn, state?.summaries?.get(h.path)?.[f.id]) : "";
      return { kind: GridCellKind.Text, data: text, displayData: text, allowOverlay: false, readonly: true, contentAlign: "right" };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fields, collapsed, view.config.summaries, state?.summaries, client, JSON.stringify(levels)],
  );

  const getCellContent = useCallback(
    ([col, row]: Item): GridCell => {
      const f = fields[col];
      const id = idAt(row);
      const h = layout.at(row)?.header;
      if (h?.kind === "header") return headerCell(h, col);
      if (!f || id === undefined) return { kind: GridCellKind.Loading, allowOverlay: false };
      const rec = client.row(tableId, id);
      const cell = toGridCell(f, rec, writable, client.members, wrapText, client.buttonBusy.has(`${f.id}:${id}`));
      const st = f.options.ai ? rec?.ai?.[f.id] : undefined;
      const result = st ? aiCell(cell, st, aiColors) : cell.themeOverride?.textDark === MATCH_TEXT
        ? { ...cell, themeOverride: { ...cell.themeOverride, textDark: palette.linkColor } } : cell;
      const draft = writable && rec ? { ...result, sourceId: id, sourceField: f.id, revision: rec.revision } : result;
      return excluded && !excluded.has(id) ? { ...draft, themeOverride: { ...draft.themeOverride, bgCell: palette.accentLight } } : draft;
    },
    // Redraw for row and metadata changes, not remote cursors.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [palette, aiColors, fields, idAt, layout, excluded, headerCell, client, tableId, writable, wrapText, client.getVersion(), recordsVersion],
  );

  const lastRegion = useRef<Rectangle>({ x: 0, y: 0, width: 10, height: 40 });
  const onVisibleRegionChanged = useCallback((r: Rectangle) => {
    lastRegion.current = r;
    if (!grid || grid.signal.aborted) return;
    const load = async () => {
      const end = r.y + r.height + 1;
      const visible = layout.offsets(r.y, end);
      grid.setViewport(visible);
      const ids = await grid.resolve(visible);
      if (lastRegion.current !== r) return;
      client.ensureRows(tableId, ids);
      const ahead = await grid.resolve(layout.offsets(end, end + 200));
      if (lastRegion.current === r) client.ensureRows(tableId, ahead);
    };
    void load().catch(error => { if (!grid.signal.aborted) toastError(error); });
  }, [client, tableId, grid, layout]);
  useEffect(() => onVisibleRegionChanged(lastRegion.current), [onVisibleRegionChanged]);

  const toggleGroup = useCallback(
    (path: string) => {
      const next = new Set(collapsed);
      if (!next.delete(path)) next.add(path);
      setCollapsed(next);
    }, [collapsed, setCollapsed],
  );

  const onCellClicked = useCallback(
    ([col, row]: Item, args?: { localEventX: number; bounds: Rectangle }) => {
      const h = layout.at(row)?.header;
      if (h) return toggleGroup(h.path);
      const f = fields[col];
      const id = idAt(row);
      if (f?.type === "button" && id !== undefined) runButtonField(client, f, id);
      // A click on a matched value opens its record; a click beside it only selects the cell.
      const rec = f?.options.match && id !== undefined ? client.row(tableId, id) : undefined;
      const list = rec?.matches?.[f!.id];
      const target = list?.length ? client.schema.fields.find(x => x.id === f!.options.match!.fieldId) : undefined;
      if (target && args && args.localEventX <= theme.cellHorizontalPadding! + textWidth(String(rec!.cells[f!.id] ?? ""))) {
        if (list!.length === 1) handlers.onOpenRecord(target.tableId, list![0].id);
        else setMenu({ anchor: new DOMRect(args.bounds.x, args.bounds.y, args.bounds.width, args.bounds.height), items: list!.map(v => ({ label: v.t || "Unnamed record", icon: "expand", onClick: () => handlers.onOpenRecord(target.tableId, v.id) })) });
      }
      const st = f?.options.ai && id !== undefined ? client.row(tableId, id)?.ai?.[f.id] : undefined;
      if (st?.s === "error" && st.e) toast(st.e, "error");
    },
    [layout, toggleGroup, fields, idAt, client, tableId, handlers],
  );

  const readCells = useCallback(async (offsets: number[], cols: number[]) => {
    if (!grid) throw new Error("Wait for the view to load.");
    const ids = await grid.resolve(offsets);
    const rows = await client.snapshots(tableId, ids);
    grid.signal.throwIfAborted();
    return ids.map(id => {
      const row = client.row(tableId, id) ?? rows.get(id);
      return cols.map(col => toGridCell(fields[col], row, writable, client.members, wrapText));
    });
  }, [grid, client, tableId, fields, writable, wrapText]);

  const cellsForSelection = useCallback((r: Rectangle) => async () => {
    try {
      checkRange(r.height, r.width);
      return await readCells(layout.offsets(r.y, r.y + r.height), Array.from({ length: r.width }, (_, i) => r.x + i));
    } catch (error) { toastError(error); return []; }
  }, [readCells, layout]);

  // ClipboardEvent expires before a remote page arrives. Start the write during the
  // user gesture and supply promises for both spreadsheet and plain text formats.
  const copy = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    const range = selection.current?.range;
    if (!range && !selection.rows.length && !selection.columns.length) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      const cols = range ? Array.from({ length: range.width }, (_, i) => range.x + i)
        : selection.columns.length ? selection.columns.toArray() : fields.map((_, i) => i);
      checkRange(range?.height ?? (selection.rows.length || layout.length), cols.length);
      const offsets = range ? layout.offsets(range.y, range.y + range.height)
        : selection.rows.length ? selection.rows.toArray().flatMap(y => layout.position(y) ?? []) : layout.offsets(0, layout.length);
      if (!offsets.length) return;
      const loaded = offsets.map(index => grid?.peek(index));
      if (loaded.every(id => id !== undefined && client.row(tableId, id))) {
        const cells = loaded.map(id => cols.map(col => toGridCell(fields[col], client.row(tableId, id!), writable, client.members, wrapText)));
        const data = getCopyBufferContents(cells, cols);
        event.clipboardData.setData("text/plain", data.textPlain);
        event.clipboardData.setData("text/html", data.textHtml);
        return;
      }
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Copying unloaded records requires clipboard access in a secure browser context.");
      const data = readCells(offsets, cols).then(cells => getCopyBufferContents(cells, cols));
      void navigator.clipboard.write([new ClipboardItem({
        "text/plain": data.then(d => new Blob([d.textPlain], { type: "text/plain" })),
        "text/html": data.then(d => new Blob([d.textHtml], { type: "text/html" })),
      })]).catch(toastError);
    } catch (error) { toastError(error); }
  };

  const setSummary = (fieldId: string, fn: SummaryFn | null) => {
    const next = { ...(view.config.summaries ?? {}) };
    if (fn && !next[fieldId] && Object.keys(next).length >= 10) {
      toast("Choose up to 10 summary fields. Remove a summary first.", "error");
      return;
    }
    if (fn) next[fieldId] = fn;
    else delete next[fieldId];
    client.updateViewConfig(view.id, { summaries: next });
  };

  const write = useCallback(
    (updates: { id: number; cells: Cells; revision?: number }[], typecast = false, label?: string) => {
      if (!writable || !updates.length) return;
      client.updateCells(tableId, updates, { typecast, label });
    },
    [client, tableId, writable],
  );

  const onCellEdited = useCallback(
    ([col, row]: Item, cell: EditableGridCell) => {
      const f = fields[col];
      const draft = cell as DraftCell;
      const id = draft.sourceId ?? idAt(row);
      if (!f || id === undefined || COMPUTED_TYPES.has(f.type) || (draft.sourceField && draft.sourceField !== f.id)) return;
      const v = valueFromCell(cell);
      if (v === undefined) return;
      write([{ id, cells: { [f.id]: v }, revision: draftRevision(cell, id, f.id) }]);
    },
    [fields, idAt, write],
  );

  const onCellsEdited = useCallback(
    (list: readonly { location: Item; value: EditableGridCell }[]) => {
      const byRow = new Map<number, Cells>();
      for (const { location: [col, row], value } of list) {
        const f = fields[col];
        const draft = value as DraftCell;
        const id = list.length === 1 ? draft.sourceId ?? idAt(row) : idAt(row);
        if (!f || id === undefined || COMPUTED_TYPES.has(f.type) || (draft.sourceField && draft.sourceField !== f.id)) continue;
        const v = valueFromCell(value as GridCell);
        if (v === undefined) continue;
        const cells = byRow.get(id) ?? {};
        cells[f.id] = v;
        byRow.set(id, cells);
      }
      write([...byRow].map(([id, cells]) => ({
        id, cells, revision: list.length === 1 ? draftRevision(list[0].value, id, Object.keys(cells)[0]) : undefined,
      })), false, list.length > 1 ? "Fill" : "Edit");
      return true;
    },
    [fields, idAt, write],
  );

  const fill = async (source: Rectangle, dest: Rectangle) => {
    if (!grid || !writable) return;
    checkRange(dest.height, dest.width);
    const pattern = await cellsForSelection(source)();
    if (!pattern[0]?.length) return;
    const ids = await grid.resolve(layout.offsets(dest.y, dest.y + dest.height));
    const origin = layout.offsets(dest.y, source.y).length;
    const updates = ids.flatMap((id, i) => {
      const cells: Cells = {};
      const line = pattern[((i - origin) % pattern.length + pattern.length) % pattern.length];
      for (let x = dest.x; x < dest.x + dest.width; x++) {
        if (i >= origin && i < origin + pattern.length && x >= source.x && x < source.x + source.width) continue;
        const f = fields[x];
        const cell = line[((x - source.x) % source.width + source.width) % source.width];
        if (!f || COMPUTED_TYPES.has(f.type) || ("readonly" in cell && cell.readonly)) continue;
        const value = valueFromCell(cell);
        if (value !== undefined) cells[f.id] = value;
      }
      return Object.keys(cells).length ? [{ id, cells }] : [];
    });
    write(updates, false, "Fill");
  };

  const onPaste = useCallback(
    async (target: Item, values: readonly (readonly string[])[]) => {
      if (!writable || !grid || !values.length) return;
      let [col0, row0] = target;
      checkRange(values.length);
      checkRange(values.length, Math.max(...values.map(line => line.length)));
      let data = values;
      // A single copied value fills the whole selected range, like Excel.
      const range = selection.current?.range;
      if (values.length === 1 && values[0].length === 1 && range && range.width * range.height > 1) {
        checkRange(range.height, range.width);
        col0 = range.x;
        row0 = range.y;
        const height = layout.offsets(row0, row0 + range.height).length;
        data = Array.from({ length: height }, () => Array.from({ length: range.width }, () => values[0][0]));
      }
      const updates: { id: number; cells: Cells }[] = [];
      const creates: { cells: Cells }[] = [];
      const targets = await grid.resolve(layout.offsets(row0, layout.length, data.length));
      if (targets.length < data.length && state?.total === undefined) throw new Error("Wait for the record count before appending.");
      data.forEach((line, i) => {
        const cells: Cells = {};
        line.forEach((text, j) => {
          const f = fields[col0 + j];
          if (!f || COMPUTED_TYPES.has(f.type)) return;
          cells[f.id] = f.type === "attachment" ? undefined : text;
        });
        const id = targets[i];
        if (id === undefined) creates.push({ cells });
        else updates.push({ id, cells });
      });
      const apply = () => {
        if (updates.length) write(updates, true, "Paste");
        if (creates.length) client.createRows(tableId, creates, { typecast: true });
      };
      // A paste that adds records is checked against the plan first, so it is never half applied.
      if (creates.length) await post(`/api/bases/${client.baseId}/rows/check`, { count: creates.length });
      grid.signal.throwIfAborted();
      apply();
    },
    [writable, selection, fields, grid, layout, state?.total, write, client, tableId],
  );

  const clearSelection = useCallback(
    async (sel: GridSelection) => {
      if (!grid || !writable) return;
      if (sel.rows.length > 0) {
        checkRange(sel.rows.length);
        const rows = await grid.resolve(sel.rows.toArray().flatMap(y => layout.position(y) ?? []));
        if (rows.length) {
          client.deleteRows(tableId, rows);
          toast(rows.length === 1 ? "Record deleted" : `${rows.length} records deleted`, "info", { label: "Undo", run: () => client.undo() });
        }
        return false;
      }
      const rects = [sel.current?.range, ...(sel.current?.rangeStack ?? [])].filter((r): r is Rectangle => !!r);
      const byRow = new Map<number, Cells>();
      checkRange(rects.reduce((n, r) => n + r.height, 0));
      for (const r of rects) {
        checkRange(r.height, r.width);
        for (const id of await grid.resolve(layout.offsets(r.y, r.y + r.height))) {
          for (let x = r.x; x < r.x + r.width; x++) {
            const f = fields[x];
            if (!f || COMPUTED_TYPES.has(f.type)) continue;
            const cells = byRow.get(id) ?? {};
            cells[f.id] = null;
            byRow.set(id, cells);
          }
        }
      }
      write([...byRow].map(([id, cells]) => ({ id, cells })), false, "Clear");
      return false;
    },
    [client, tableId, grid, layout, writable, fields, write],
  );

  const cellRect = useCallback((col: number, row: number): DOMRect | null => {
    const b = ref.current?.getBounds(col, row);
    return b ? new DOMRect(b.x, b.y, b.width, b.height) : null;
  }, []);

  const onCellActivated = useCallback(
    ([col, row]: Item) => {
      // Enter on a group header row collapses or expands it, like a click.
      const h = layout.at(row)?.header;
      if (h) return toggleGroup(h.path);
      const f = fields[col];
      const id = idAt(row);
      if (!f || id === undefined) return;
      if (COMPUTED_TYPES.has(f.type) || !writable) {
        if (f.type !== "checkbox") handlers.onExpand(id);
        return;
      }
      if (POPOVER_TYPES.has(f.type)) {
        const rect = cellRect(col, row);
        if (rect) setEdit({ rowId: id, field: f, rect, initial: client.row(tableId, id) });
      }
    },
    [client, tableId, fields, idAt, writable, handlers, cellRect, layout, toggleGroup],
  );

  const onGridSelectionChange = useCallback(
    (sel: GridSelection) => {
      if (sel.rows.length > RANGE_LIMIT || sel.rows.length * fields.length > 100000) {
        toast("For large selections, use Select all matching.", "error");
        return;
      }
      if (grouped && sel.rows.length) {
        let rows = sel.rows;
        for (const y of sel.rows.toArray()) if (layout.position(y) === undefined) rows = rows.remove(y);
        sel = { ...sel, rows };
      }
      setSelection(sel);
      const cell = sel.current?.cell;
      if (cell) client.sendCursor(tableId, idAt(cell[1]), fields[cell[0]]?.id);
    },
    [client, tableId, idAt, fields, grouped, layout],
  );

  const highlightRegions: Highlight[] = useMemo(() => {
    const out: Highlight[] = [];
    for (const p of client.presence) {
      if (p.tableId !== tableId || p.rowId === undefined || !p.fieldId) continue;
      const x = fields.findIndex(f => f.id === p.fieldId);
      const index = grid?.indexOf(p.rowId) ?? -1;
      const y = layout.displayIndex(index);
      if (layout.at(y)?.header) continue;
      if (x >= 0 && y >= 0) out.push({ color: p.color, range: { x, y, width: 1, height: 1 }, style: "solid-outline" });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.presence, tableId, fields, grid, layout, recordsVersion]);

  const onHeaderMenuClick = useCallback(
    (col: number, b: Rectangle) => {
      const f = fields[col];
      if (!f) return;
      const anchor = new DOMRect(b.x, b.y, b.width, b.height);
      const primary = client.table(tableId)?.primaryFieldId === f.id;
      const sorts = view.config.sorts ?? [];
      setMenu({
        anchor,
        items: [
          { label: "Edit field", icon: "edit", disabled: !client.canEditSchema, onClick: () => handlers.onEditField(f.id, anchor) },
          ...(f.options.ai ? aiHeaderItems(client, tableId, f, writable, aiProblem(f)) : []),
          { label: "Insert left", icon: "plus", disabled: !client.canEditSchema || primary, onClick: () => handlers.onInsertField(anchor, { beforeFieldId: f.id }) },
          { label: "Insert right", icon: "plus", disabled: !client.canEditSchema, onClick: () => handlers.onInsertField(anchor, { afterFieldId: f.id }) },
          "sep",
          ...(f.type === "pathLookup"
            ? (pathProblem(f) ? [{ label: `${pathProblem(f)}. Its cells stay empty.`, icon: "x", disabled: true, onClick: () => undefined } as MenuItem] : [])
            : [
                { label: client.canEditSchema ? "Sort shared view first to last" : "Sort first to last", icon: "sort", onClick: () => client.updateViewConfig(view.id, { sorts: [{ fieldId: f.id, dir: "asc" }, ...sorts.filter(s => s.fieldId !== f.id)] }) },
                { label: client.canEditSchema ? "Sort shared view last to first" : "Sort last to first", icon: "sort", onClick: () => client.updateViewConfig(view.id, { sorts: [{ fieldId: f.id, dir: "desc" }, ...sorts.filter(s => s.fieldId !== f.id)] }) },
              ]),
          {
            label: client.canEditSchema ? "Filter shared view by this field" : "Filter by this field",
            icon: "filter",
            onClick: () => {
              const filters = view.config.filters ?? { conjunction: "and" as const, conditions: [] };
              client.updateViewConfig(view.id, { filters: { ...filters, conditions: [...filters.conditions, { fieldId: f.id, op: f.type === "checkbox" ? "eq" : "notempty" }] } });
              toast("Filter added. Adjust it from the Filter button.");
            },
          },
          { label: client.canEditSchema ? "Hide field in shared view" : "Hide field for this session", icon: "eye", disabled: primary, onClick: () => client.updateViewConfig(view.id, { hidden: [...(view.config.hidden ?? []), f.id] }) },
          ...(summaryOptions(f).length
            ? ([
                "sep",
                ...summaryOptions(f).map(fn => ({ label: `${grouped ? "Group and view summary" : "View summary"}: ${SUMMARY_LABELS[fn]}`, icon: view.config.summaries?.[f.id] === fn ? "check" : "rollup", onClick: () => setSummary(f.id, fn) })),
                { label: "No summary", disabled: !view.config.summaries?.[f.id], onClick: () => setSummary(f.id, null) },
              ] as (MenuItem | "sep")[])
            : []),
          "sep",
          {
            label: "Delete field",
            icon: "trash",
            danger: true,
            disabled: !client.canEditSchema || primary,
            onClick: () => {
              if (!window.confirm(`Delete the field "${f.name}"? This cannot be undone.`)) return;
              client.schemaOp({ op: "deleteField", fieldId: f.id }).catch(e => toast(String(e.message ?? e), "error"));
            },
          },
        ],
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fields, client, tableId, view, writable, handlers, aiServices],
  );

  const onCellContextMenu = useCallback(
    ([col, row]: Item, e: { preventDefault: () => void; bounds: Rectangle; localEventX: number; localEventY: number }) => {
      e.preventDefault();
      const span = layout.at(row);
      const h = span?.header;
      if (h && span) {
        const anchor = new DOMRect(e.bounds.x + e.localEventX, e.bounds.y + e.localEventY, 0, 0);
        setMenu({
          anchor,
          items: [
            { label: collapsed.has(h.path) ? "Expand group" : "Collapse group", icon: "chevron", onClick: () => toggleGroup(h.path) },
            {
              label: "Add record to this group",
              icon: "plus",
              disabled: !writable,
              onClick: async () => {
                if (!grid) return;
                const [afterId] = await grid.resolve([span.offset + h.count - 1]).catch(error => { toastError(error); return []; });
                if (afterId === undefined) return;
                const created = await client.createRows(tableId, [{ cells: groupCells(levelFields.slice(0, h.level + 1), h.keys) }], { afterId });
                if (created[0]) handlers.onExpand(created[0].id);
              },
            },
            "sep",
            { label: "Collapse all", onClick: () => setCollapsed(new Set(layout.paths.keys())) },
            { label: "Expand all", onClick: () => setCollapsed(new Set()) },
          ],
        });
        return;
      }
      const id = idAt(row);
      if (id === undefined || !grid) return;
      const anchor = new DOMRect(e.bounds.x + e.localEventX, e.bounds.y + e.localEventY, 0, 0);
      const selectedIndices = new Set<number>();
      if (selection.rows.length) {
        if (selection.rows.length <= RANGE_LIMIT) for (const y of selection.rows.toArray()) selectedIndices.add(y);
      } else {
        for (const range of [selection.current?.range, ...(selection.current?.rangeStack ?? [])]) {
          if (!range) continue;
          if (range.height + selectedIndices.size > RANGE_LIMIT) { selectedIndices.clear(); break; }
          for (let i = range.y; i < range.y + range.height; i++) selectedIndices.add(i);
        }
      }
      const selectedRows = [...selectedIndices].flatMap(y => layout.position(y) ?? []);
      const targets = selectedIndices.has(row) ? selectedRows : [layout.position(row)!];
      const aiField = fields[col]?.options.ai ? fields[col] : undefined;
      setMenu({
        anchor,
        items: [
          ...(aiField
            ? ([
                {
                  label: targets.length > 1 ? `Regenerate ${targets.length} records` : "Regenerate",
                  icon: "refresh",
                  disabled: !writable,
                  onClick: () => grid.resolve(targets).then(rowIds => client.aiGenerate(tableId, aiField.id, { rowIds })).catch(toastError),
                },
                "sep",
              ] as (MenuItem | "sep")[])
            : []),
          { label: "Expand record (Shift+Space)", icon: "expand", onClick: () => handlers.onExpand(id) },
          ...(excluded ? [{ label: excluded.has(id) ? "Include in selection" : "Exclude from selection", onClick: () => toggleExcluded(id) }] : []),
          "sep",
          { label: "Insert record above", icon: "plus", disabled: !writable, onClick: () => client.createRows(tableId, [{}], { beforeId: id }) },
          { label: "Insert record below", icon: "plus", disabled: !writable, onClick: () => client.createRows(tableId, [{}], { afterId: id }) },
          {
            label: "Duplicate record",
            icon: "copy",
            disabled: !writable,
            onClick: () => {
              const r = client.row(tableId, id);
              if (!r) return;
              const cells: Cells = {};
              for (const f of client.fields(tableId)) if (!COMPUTED_TYPES.has(f.type) && r.cells[f.id] !== undefined) cells[f.id] = r.cells[f.id];
              client.createRows(tableId, [{ cells }], { afterId: id });
            },
          },
          "sep",
          {
            label: "Delete record",
            icon: "trash",
            danger: true,
            disabled: !writable,
            onClick: () => {
              client.deleteRows(tableId, [id]);
              toast("Record deleted", "info", { label: "Undo", run: () => client.undo() });
            },
          },
          ...(selectedRows.length > 1
            ? ([{
                label: `Delete ${selectedRows.length} selected records`,
                icon: "trash",
                danger: true,
                disabled: !writable,
                onClick: () => {
                  void grid.resolve(selectedRows).then(ids => {
                    client.deleteRows(tableId, ids);
                    toast(`${ids.length} records deleted`, "info", { label: "Undo", run: () => client.undo() });
                  }, toastError);
                },
              }] as MenuItem[])
            : []),
        ],
      });
    },
    [idAt, selection, client, tableId, writable, handlers, layout, grid, excluded, toggleExcluded, collapsed, setCollapsed, toggleGroup, levelFields, fields],
  );

  const onColumnResize = useCallback(
    (col: GridColumn, w: number) => {
      if (!col.id) return;
      client.updateViewConfig(view.id, { widths: { ...(view.config.widths ?? {}), [col.id]: Math.round(w) } }, 500);
    },
    [client, view],
  );

  const onColumnMoved = useCallback(
    (from: number, to: number) => {
      if (from === 0 || to === 0) return;
      const order = client.orderedFields(view).map(f => f.id);
      const moving = fields[from].id, target = fields[to].id;
      const without = order.filter(id => id !== moving);
      const at = without.indexOf(target) + (to > from ? 1 : 0);
      without.splice(at, 0, moving);
      client.updateViewConfig(view.id, { fieldOrder: without });
    },
    [client, view, fields],
  );

  const onRowMoved = useCallback(
    (from: number, to: number) => {
      if (view.config.sorts?.length) {
        toast("Remove sorts to reorder records by dragging.");
        return;
      }
      if (!grid || !writable || from === to) return;
      const source = layout.position(from), target = layout.position(to);
      if (source === undefined || target === undefined || layout.at(from)?.path !== layout.at(to)?.path) {
        toast("Drag records within their group. To move one to another group, change its grouped field.");
        return;
      }
      const down = from < to;
      void grid.resolve([source, target, source + (down ? 1 : -1)]).then(([id, anchor, previous]) =>
        client.moveBetween(view, id, down ? anchor : null, down ? null : anchor, down ? null : previous, down ? previous : null),
      ).catch(toastError);
    },
    [view, grid, layout, client, writable],
  );

  const onRowAppended = useCallback(async () => {
    if (writable) await client.createRows(tableId, [{}]);
    return undefined;
  }, [client, tableId, writable]);

  /** For a value that should match a record of another table but does not, says so on hover. */
  const matchHint = useCallback(
    ([col, row]: Item): string => {
      const f = fields[col];
      const id = idAt(row);
      if (!f?.options.match || id === undefined) return "";
      const rec = client.row(tableId, id);
      const target = client.schema.fields.find(x => x.id === f.options.match!.fieldId);
      if (!rec || !target || !rec.cells[f.id] || rec.matches?.[f.id]?.length || matchProblem(f, client.schema.fields)) return "";
      return matchMissText(client, target);
    },
    [fields, idAt, client, tableId],
  );

  const onItemHovered = useCallback(
    (args: { kind: string; location: Item }) => {
      if (wrap.current) wrap.current.title = args.kind === "cell" ? matchHint(args.location) : "";
      if (args.kind !== "cell" || args.location[1] < 0) return setHoverRow(null);
      const b = ref.current?.getBounds(0, args.location[1]);
      if (b) setHoverRow({ row: args.location[1], rect: b });
    },
    [matchHint],
  );

  const wrapRect = wrap.current?.getBoundingClientRect();
  const expandBtn = hoverRow && wrapRect && idAt(hoverRow.row) !== undefined && (
    <button
      className="grid-expand"
      style={{ left: hoverRow.rect.x - wrapRect.left + hoverRow.rect.width - 26, top: hoverRow.rect.y - wrapRect.top + Math.min(hoverRow.rect.height, ROW_HEIGHTS.short) / 2 - 11 }}
      onClick={() => handlers.onExpand(idAt(hoverRow.row)!)}
      title="Expand record (Shift+Space)"
      aria-label="Expand record"
    >
      <Icon name="expand" size={13} />
    </button>
  );

  const editRow = edit ? client.row(tableId, edit.rowId) ?? edit.initial : undefined;

  return (
    <div
      className="grid-wrap"
      ref={wrap}
      onCopyCapture={copy}
      onMouseLeave={() => setHoverRow(null)}
      onKeyDown={e => {
        if (e.key === " " && e.shiftKey && selection.current) {
          const index = layout.position(selection.current.cell[1]);
          if (grid && index !== undefined) {
            e.preventDefault();
            void grid.resolve([index]).then(([id]) => handlers.onExpand(id), toastError);
          }
        }
      }}
    >
      {state?.error && <div className="grid-error" role="alert">{state.error} <button className="btn btn-sm" onClick={() => client.queryView(view.id, search)}>Retry</button></div>}
      <DataEditor
        ref={ref}
        width={size.w}
        height={size.h}
        columns={columns}
        getCellContent={getCellContent}
        rows={layout.length}
        customRenderers={[chipsRenderer, groupHeaderRenderer, buttonRenderer, aiRenderer]}
        headerIcons={AI_HEADER_ICONS}
        getCellsForSelection={cellsForSelection}
        getRowThemeOverride={grouped ? row => (layout.at(row)?.header ? { bgCell: palette.bgHeader, bgCellMedium: palette.bgHeader } : undefined) : undefined}
        onCellClicked={onCellClicked}
        rowMarkers={grouped ? { kind: "checkbox", width: 36 } : { kind: "both", width: Math.max(44, String(total).length * 9 + 24) }}
        theme={palette}
        rowHeight={rowHeight}
        headerHeight={HEADER_HEIGHT}
        freezeColumns={1}
        smoothScrollX
        smoothScrollY
        fillHandle={writable}
        rangeSelect="multi-rect"
        columnSelect="multi"
        rowSelect="multi"
        onFillPattern={event => {
          event.preventDefault();
          void fill(event.patternSource, event.fillDestination).catch(toastError);
        }}
        onPaste={(target, values) => { void onPaste(target, values).catch(toastError); return false; }}
        onCellEdited={onCellEdited}
        onCellsEdited={onCellsEdited}
        onDelete={sel => { void clearSelection(sel).catch(toastError); return false; }}
        onCellActivated={onCellActivated}
        gridSelection={selection}
        onGridSelectionChange={onGridSelectionChange}
        onVisibleRegionChanged={onVisibleRegionChanged}
        highlightRegions={highlightRegions}
        onHeaderMenuClick={onHeaderMenuClick}
        onHeaderContextMenu={(col, e) => {
          e.preventDefault();
          onHeaderMenuClick(col, e.bounds);
        }}
        onCellContextMenu={onCellContextMenu}
        onColumnResize={onColumnResize}
        onColumnMoved={writable ? onColumnMoved : undefined}
        onRowMoved={writable && !view.config.sorts?.length ? onRowMoved : undefined}
        onItemHovered={onItemHovered}
        trailingRowOptions={writable ? { hint: "Click to add record", sticky: false, tint: true } : undefined}
        onRowAppended={writable ? onRowAppended : undefined}
        rightElement={
          client.canEditSchema ? (
            <button className="grid-add-col" onClick={e => handlers.onInsertField(e.currentTarget.getBoundingClientRect(), {})} aria-label="Add field">
              <Icon name="plus" />
            </button>
          ) : undefined
        }
        rightElementProps={{ sticky: false, fill: false }}
        keybindings={{ search: false, selectAll: true, downFill: true, rightFill: true }}
      />
      {expandBtn}
      {edit && editRow && (
        <Popover anchor={edit.rect} onClose={() => setEdit(null)} width={edit.field.type === "longText" ? 360 : 300} className="cell-popover">
          <FieldValueEditor
            field={edit.field}
            value={rawValue(edit.field, editRow)}
            autoFocus
            ctx={{ members: client.members, searchLinked: (t, q) => client.searchRecords(t, q), upload: f => client.uploadAttachment(f) }}
            onChange={(v, opts) => client.updateCells(tableId, [{ id: edit.rowId, revision: editRow.revision, cells: { [edit.field.id]: v } }], { typecast: opts?.typecast })}
            onDone={() => {
              setEdit(null);
              ref.current?.focus();
            }}
          />
        </Popover>
      )}
      {menu && <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Column title of an AI field while it has queued cells. */
function aiTitle(f: Field, p: AiProgress | undefined, problem: string | null): string {
  if (problem) return `${f.name} (needs attention)`;
  return p ? `${f.name} (${p.done.toLocaleString()} of ${p.total.toLocaleString()})` : f.name;
}

function aiHeaderItems(client: BaseClient, tableId: string, f: Field, writable: boolean, problem: string | null): (MenuItem | "sep")[] {
  const queued = (n: number) => toast(n ? `Queued ${n.toLocaleString()} record${n === 1 ? "" : "s"}` : "Nothing to generate");
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "error");
  return [
    "sep",
    ...(problem ? [{ label: `${problem}. Cells wait until it is fixed.`, icon: "x", disabled: true, onClick: () => undefined } as MenuItem] : []),
    {
      label: "Regenerate all",
      icon: "refresh",
      disabled: !writable,
      onClick: () => {
        const n = client.table(tableId)?.rowCount ?? 0;
        if (!window.confirm(`Regenerate all ${n.toLocaleString()} records of "${f.name}"? Cells edited by hand are replaced too.`)) return;
        client.aiGenerate(tableId, f.id).then(r => queued(r.queued), fail);
      },
    },
    { label: "Generate missing", icon: "sparkle", disabled: !writable, onClick: () => client.aiGenerate(tableId, f.id, { missingOnly: true }).then(r => queued(r.queued), fail) },
    { label: "Stop generating", icon: "x", disabled: !writable || !client.aiProgress.has(f.id), onClick: () => client.aiStop(tableId, f.id).then(() => toast("Stopped"), fail) },
  ];
}
