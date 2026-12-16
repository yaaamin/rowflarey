// Client-side state for one open base: schema, a row cache per table, query results per view,
// realtime updates over WebSocket, optimistic edits and an undo / redo stack.
import { can } from "../../shared/permissions";
import { useEffect, useSyncExternalStore } from "react";
import { BaseMetadata, Channel, EditHistory, PendingEdits, RecordWindows, WINDOW_ROWS } from "./clientState";
import { BaseSync } from "./baseSync";
import { ApiError, api, get, post, type BaseInfo } from "../api";
import { refreshUnread } from "../notifications";
import { toastError } from "../toast";
import { setLimitContext } from "../limits";
import type { Cells, Dashboard, Field, FieldOptions, FieldType, RecordComment, Row, Schema, ServerMessage, Table, View, ViewConfig } from "../../shared/types";
import type { ActivityEntry } from "../../worker/base/activity";
import type { AiProgress } from "../../shared/ai";
import { displayCell } from "../../shared/cells";
import { validSummaries, type GroupRun } from "./gridGroups";
import { GridWindows } from "./gridWindows";
import { measureGrid } from "./gridMeasurements";
import type { RowOp, SchemaOp } from "../../worker/base-do";
import type { AggregateInput, AggregateResult, GroupKey } from "../../worker/base/aggregate";

export interface ViewState {
  ids: number[];
  grid?: GridWindows;
  outline?: GroupRun[];
  /** The gallery retains a prefix. Other non-grid views render one page at a time. */
  pageStart?: number;
  /** Exact count only. */
  total?: number;
  nextCursor?: string;
  countPending?: boolean;
  groups?: (string | null)[];
  /** Grid grouping: per id, the key of each group level (JSON text for arrays), null when empty. */
  groupKeys?: (string | null)[][];
  /** Summaries by group path and field id. The empty path holds all matching records. */
  summaries?: Map<string, Record<string, number | string | null>>;
  loading: boolean;
  error?: string;
}

interface MutationResult {
  changes: { tableId: string; rows: Row[] }[];
  deleted: { tableId: string; ids: number[] }[];
  schema?: Schema;
}

const FETCH_CHUNK = WINDOW_ROWS;

class ViewResults extends Map<string, ViewState> {
  readonly channels = new Map<string, Channel>();
  channel(id: string) {
    let channel = this.channels.get(id);
    if (!channel) this.channels.set(id, channel = new Channel());
    return channel;
  }
  override set(id: string, state: ViewState) {
    super.set(id, state);
    this.channels.get(id)?.notify();
    return this;
  }
}

/** The browser's time zone, so dashboard day buckets match the clock people read. */
const localZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

export class BaseClient {
  info: BaseInfo;
  get schema() { return this.info.schema; }
  private set schema(schema: Schema) { this.info = this.metadata.save({ ...this.info, schema }); }
  get members() { return this.info.members; }
  readonly clientId = Math.random().toString(36).slice(2, 10);
  readonly sync = new BaseSync({
    info: () => this.info,
    refresh: () => this.refreshMetadata(),
    revoke: reload => this.revoke(reload),
    receive: msg => this.onMessage(msg),
  });
  get presence() { return this.sync.presence; }
  get connected() { return this.sync.connected; }
  private rows = new RecordWindows();
  private lifetime = new AbortController();
  private requests = new Map<string, { key: string; controller: AbortController; promise: Promise<void> }>();
  private tableChannels = new Map<string, Channel>();
  readonly pending = new PendingEdits();
  readonly history = new EditHistory();
  private renders = new Map<string, number>();
  trackRender(key: string) { this.renders.set(key, (this.renders.get(key) ?? 0) + 1); }
  diagnostics() { return { ...this.rows.stats(), renders: Object.fromEntries(this.renders) }; }
  measureGrid() { return measureGrid(() => this.rows.stats().bytes, this.lifetime.signal); }
  private inflight = new Map<string, Set<number>>();
  private rowReads = new Map<string, AbortController>();
  private readSignal(tableId: string) {
    let controller = this.rowReads.get(tableId);
    if (!controller) this.rowReads.set(tableId, controller = new AbortController());
    return controller.signal;
  }
  private cancelReads(tableId: string) {
    this.rowReads.get(tableId)?.abort();
    this.rowReads.delete(tableId);
    this.inflight.delete(tableId);
  }

  private async read<T>(path: string, body: unknown, signal = this.lifetime.signal): Promise<T> {
    this.lifetime.signal.throwIfAborted();
    signal.throwIfAborted();
    try {
      const result = await post<T>(path, body, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (!signal.aborted && !this.closed && error instanceof ApiError && [401, 403].includes(error.status)) this.revoke(false);
      throw error;
    }
  }
  private views = new ViewResults();
  viewChannel(id: string) { return this.views.channel(id); }
  tableChannel(id: string) {
    let channel = this.tableChannels.get(id);
    if (!channel) this.tableChannels.set(id, channel = new Channel());
    return channel;
  }
  private viewControllers = new Map<string, AbortController>();
  private viewSearch = new Map<string, string>();
  private requeryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private metadataChanges = new Channel();
  private dataListeners = new Set<(tableId: string) => void>();
  private autoListeners = new Set<() => void>();
  private commentListeners = new Set<(tableId: string, rowId: number) => void>();
  /** Button cells waiting for their automation ("fieldId:recordId"). */
  buttonBusy = new Set<string>();
  private get closed() { return this.lifetime.signal.aborted; }
  private viewSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Views whose local config has changes not yet confirmed by the server: change counter at the last edit. */
  private viewEdits = new Map<string, number>();
  private editSeq = 0;
  private viewRange = new Map<string, { from: string; to: string }>();
  private unscheduled = new Map<string, number[]>();

  constructor(info: BaseInfo, private metadata = new BaseMetadata()) {
    this.info = metadata.save(info);
    setLimitContext(info.base.workspace_id, info.role);
  }

  static async open(baseId: string): Promise<BaseClient> {
    const metadata = new BaseMetadata();
    const c = new BaseClient(await metadata.load(baseId), metadata);
    c.sync.connect();
    return c;
  }

  get baseId() {
    return this.info.base.id;
  }
  get canEditSchema() {
    return this.writable && can(this.info.role, "schema");
  }

  get writable() {
    return this.info.writable;
  }

  // ---------- subscription ----------

  subscribe = this.metadataChanges.subscribe;
  getVersion = this.metadataChanges.snapshot;
  private emit() { this.metadataChanges.notify(); }

  rename(name: string) {
    if (this.closed) return;
    this.info = this.metadata.save({ ...this.info, base: { ...this.info.base, name } });
    this.emit();
  }

  private async refreshMetadata() {
    try {
      const info = await this.metadata.load(this.baseId);
      if (this.closed) return;
      if (info.role !== this.info.role || info.me.id !== this.info.me.id || info.writable !== this.writable || info.restricted !== this.info.restricted) return this.revoke(true);
      const schema = this.schema;
      this.info = { ...info, schema };
      this.setSchema(info.schema.version >= schema.version ? info.schema : schema);
    } catch (error) {
      if (!this.closed && error instanceof ApiError && [401, 403, 404].includes(error.status)) this.revoke(false);
    }
  }

  private revoke(reload: boolean) {
    this.close();
    if (reload) window.location.reload();
    else window.location.replace("/");
  }

  close() {
    if (this.closed) return;
    this.lifetime.abort();
    for (const id of this.viewControllers.keys()) this.cancelView(id);
    for (const timer of [...this.viewSaveTimers.values(), ...this.requeryTimers.values()]) clearTimeout(timer);
    this.viewSaveTimers.clear();
    this.requeryTimers.clear();
    this.viewEdits.clear();
    this.shown.clear();
    this.viewSearch.clear();
    this.viewRange.clear();
    this.unscheduled.clear();
    this.rows.clear();
    for (const id of this.rowReads.keys()) this.cancelReads(id);
    this.views.clear();
    this.aiProgress.clear();
    this.buttonBusy.clear();
    this.info = {
      ...this.info, role: "viewer", writable: false, members: [],
      base: { ...this.info.base, name: "" },
      schema: { baseId: this.baseId, version: 0, tables: [], fields: [], views: [], dashboards: [], jobs: [] },
    };
    this.metadata.clear();
    this.history.clear();
    this.pending.clear();
    this.sync.close();
    for (const channel of [...this.tableChannels.values(), ...this.views.channels.values()]) channel.notify();
    this.emit();
  }

  // ---------- schema helpers ----------

  table(id: string): Table | undefined {
    return this.schema.tables.find(t => t.id === id);
  }
  fields(tableId: string): Field[] {
    return this.schema.fields.filter(f => f.tableId === tableId);
  }
  field(id: string): Field | undefined {
    return this.schema.fields.find(f => f.id === id);
  }
  view(id: string): View | undefined {
    return this.schema.views.find(v => v.id === id);
  }
  viewsOf(tableId: string): View[] {
    return this.schema.views.filter(v => v.tableId === tableId).sort((a, b) => (a.ord < b.ord ? -1 : 1));
  }
  /** Fields in the view's order, primary first. Includes hidden fields. */
  orderedFields(view: View): Field[] {
    const t = this.table(view.tableId);
    const list = this.fields(view.tableId);
    const order = view.config.fieldOrder ?? [];
    const pos = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => {
      if (a.id === t?.primaryFieldId) return -1;
      if (b.id === t?.primaryFieldId) return 1;
      const pa = pos.get(a.id), pb = pos.get(b.id);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return a.ord < b.ord ? -1 : 1;
    });
  }
  visibleFields(view: View): Field[] {
    const hidden = new Set(view.config.hidden ?? []);
    const primary = this.table(view.tableId)?.primaryFieldId;
    return this.orderedFields(view).filter(f => f.id === primary || !hidden.has(f.id));
  }
  memberName(id: string): string {
    if (id.startsWith("auto:")) return "Automation";
    return this.members.find(m => m.id === id)?.name ?? "Unknown";
  }

  // ---------- rows ----------

  private cache(tableId: string): Map<number, Row> {
    return this.rows.cache(tableId);
  }

  row(tableId: string, id: number): Row | undefined {
    const row = this.rows.read(tableId, id);
    return row && this.pending.overlay(tableId, row);
  }

  private putRows(tableId: string, rows: Row[]) {
    if (this.closed) return;
    this.rows.put(tableId, rows);
    this.touchRows(tableId);
  }

  private touchRows(tableId: string) {
    this.tableChannel(tableId).notify();
  }
  /** Changes whenever a cached row of the table changes, so views can skip work on other updates (presence, cursors). */
  dataVersion(tableId: string): number {
    return this.tableChannel(tableId).snapshot();
  }

  viewState(viewId: string): ViewState | undefined {
    return this.views.get(viewId);
  }

  loadMore(viewId: string) {
    const st = this.views.get(viewId);
    if (st?.nextCursor && !st.loading) void this.queryView(viewId, undefined, st.nextCursor);
  }

  private cancelView(viewId: string) {
    this.viewControllers.get(viewId)?.abort();
    this.viewControllers.delete(viewId);
    this.requests.delete(viewId);
    clearTimeout(this.requeryTimers.get(viewId));
    this.requeryTimers.delete(viewId);
  }

  queryView(viewId: string, search = this.viewSearch.get(viewId) ?? "", cursor?: string): Promise<void> {
    const view = this.view(viewId);
    if (!view || this.closed || (cursor && cursor !== this.views.get(viewId)?.nextCursor)) return Promise.resolve();
    const range = this.viewRange.get(viewId);
    const key = JSON.stringify([viewQueryKey(view), range, search, cursor]);
    const pending = this.requests.get(viewId);
    if (pending?.key === key) return pending.promise;
    this.cancelView(viewId);
    this.viewSearch.set(viewId, search);
    const controller = new AbortController();
    this.viewControllers.set(viewId, controller);
    const promise = this.fetchView(view, search, controller.signal, cursor).finally(() => {
      if (this.requests.get(viewId)?.controller === controller) this.requests.delete(viewId);
    });
    this.requests.set(viewId, { key, controller, promise });
    return promise;
  }

  private async fetchView(view: View, search: string, signal: AbortSignal, cursor?: string) {
    const viewId = view.id;
    const dated = view.type === "calendar" || view.type === "timeline";
    const range = this.viewRange.get(viewId);
    const prev = this.views.get(viewId);
    if (!cursor) this.unscheduled.delete(viewId);
    if (dated && (!range || !view.config.dateFieldId)) {
      this.views.set(viewId, { ids: [], loading: false });
      return;
    }
    const grouped = view.type === "grid" && !!view.config.groups?.length;
    this.views.set(viewId, { ...(prev ?? { ids: [] }), loading: true, error: undefined });
    const body = {
      tableId: view.tableId,
      viewId,
      search,
      // The settings as this client has them: an edit is saved a moment later, so the stored view may still be the old one.
      filters: view.config.filters ?? { conjunction: "and", conditions: [] },
      sorts: view.config.sorts ?? [],
      groupLevels: view.type === "grid" ? view.config.groups ?? [] : undefined,
      groupFieldId: view.type === "kanban" ? view.config.groupFieldId : undefined,
      limit: dated ? 1000 : view.type === "kanban" ? 600 : WINDOW_ROWS,
      dayOffset: grouped ? -new Date().getTimezoneOffset() : undefined,
      range: dated ? { startFieldId: view.config.dateFieldId, endFieldId: view.config.endDateFieldId, durationFieldId: view.type === "timeline" ? view.config.durationFieldId : undefined, ...range } : undefined,
    };
    type Res = Pick<ViewState, "ids" | "groups" | "groupKeys" | "total" | "nextCursor" | "countPending" | "outline"> & { rows: Row[]; snapshot: number };
    const url = `/api/bases/${this.baseId}/query`;
    // These layouts enumerate all displayed rows. Never append more than the cache can retain.
    const paged = dated || view.type === "kanban";
    const prefix = cursor && !paged ? prev : undefined;
    try {
      const isGrid = view.type === "grid";
      // Do not shrink a scrolled grid to its first page during a snapshot refresh.
      const count = isGrid && prev?.grid && !grouped ? undefined : "defer";
      const res = await this.read<Res>(url, { ...body, grid: isGrid, cursor, idsLimit: body.limit, count }, signal);
      if (signal.aborted) return;
      this.putRows(view.tableId, res.rows);
      const total = res.total ?? (cursor ? prev?.total : undefined);
      const countPending = total === undefined && !!res.countPending;
      const snapshot = res.snapshot;
      const grid = isGrid ? new GridWindows(res.ids, snapshot, signal, async offset => {
        try {
          const page = await this.read<Res>(url, { ...body, grid: true, snapshot, offset, limit: 0, idsLimit: WINDOW_ROWS, count: "defer" }, signal);
          return page.ids;
        } catch (e) {
          if (!signal.aborted && e instanceof ApiError && e.status === 409) void this.queryView(viewId);
          throw e;
        }
      }, () => this.views.channel(viewId).notify()) : undefined;
      this.views.set(viewId, {
        grid, outline: res.outline,
        ids: prefix ? prefix.ids.concat(res.ids) : res.ids,
        pageStart: paged ? (cursor && prev ? (prev.pageStart ?? 0) + prev.ids.length : 0) : undefined,
        groups: res.groups && prefix?.groups ? prefix.groups.concat(res.groups) : res.groups,
        groupKeys: res.groupKeys && prefix?.groupKeys ? prefix.groupKeys.concat(res.groupKeys) : res.groupKeys,
        summaries: isGrid ? prefix?.summaries : undefined, nextCursor: isGrid ? undefined : res.nextCursor, total, countPending, loading: false,
      });
      if (isGrid && !prefix?.summaries) void this.loadSummaries(viewId, signal);
      if (dated && !this.unscheduled.has(viewId)) void this.loadUnscheduled(viewId, signal);
      if (!countPending) return;
      const result = await this.read<{ total: number }>(url, { ...body, cursor: res.nextCursor, count: "only" }, signal);
      const current = this.views.get(viewId);
      if (signal.aborted || !current) return;
      this.views.set(viewId, { ...current, countPending: false, total: result.total });
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiError && e.status === 409) {
        if (cursor) void this.queryView(viewId, search);
        else this.scheduleRequery(view.tableId);
        return;
      }
      const current = this.views.get(viewId);
      this.views.set(viewId, { ...(current ?? { ids: [] }), loading: false, countPending: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Calendar and timeline: the date window to load; queries only when the window or search changed. */
  setViewRange(viewId: string, from: string, to: string, search = "") {
    const cur = this.viewRange.get(viewId);
    if (cur?.from === from && cur.to === to && this.viewSearch.get(viewId) === search && this.views.has(viewId)) return;
    this.viewRange.set(viewId, { from, to });
    this.queryView(viewId, search);
  }

  /** Records of a calendar or timeline view that have no start date (first 200). */
  unscheduledIds(viewId: string): number[] {
    return this.unscheduled.get(viewId) ?? [];
  }

  private async loadUnscheduled(viewId: string, signal: AbortSignal) {
    const v = this.view(viewId);
    if (!v?.config.dateFieldId) return;
    try {
      const res = await this.read<{ ids: number[]; rows: Row[] }>(`/api/bases/${this.baseId}/query`, {
        tableId: v.tableId,
        viewId,
        search: this.viewSearch.get(viewId) ?? "",
        extraFilters: { conjunction: "and", conditions: [{ fieldId: v.config.dateFieldId, op: "empty" }] },
        limit: WINDOW_ROWS,
      }, signal);
      if (signal.aborted) return;
      this.unscheduled.set(viewId, res.ids.slice(0, WINDOW_ROWS));
      this.putRows(v.tableId, res.rows);
    } catch {
      // The main query reports errors; the sidebar just stays empty.
    }
  }

  /** Level zero covers the full filtered result, independent of the loaded window. */
  private async loadSummaries(viewId: string, signal: AbortSignal) {
    const v = this.view(viewId);
    const levels = v?.config.groups ?? [];
    const entries = Object.entries(v ? validSummaries(this.fields(v.tableId), v.config.summaries ?? {}) : {});
    if (!v || !entries.length) return;
    const metrics = entries.map(([fieldId, fn]) => ({ fn, fieldId, as: fieldId }));
    try {
      const map = new Map<string, Record<string, number | string | null>>();
      // One request per level, all at once.
      const results = await Promise.all(
        Array.from({ length: levels.length + 1 }, (_, depth) =>
          this.read<AggregateResult>(`/api/bases/${this.baseId}/aggregate`, {
            tableId: v.tableId,
            // A saved view would add its old filters to the current session filters.
            filters: v.config.filters,
            search: this.viewSearch.get(viewId) ?? "",
            groupBy: levels.slice(0, depth).map(g => ({ fieldId: g.fieldId })),
            fanOut: false,
            dayOffset: -new Date().getTimezoneOffset(),
            metrics,
          }, signal),
        ),
      );
      for (const res of results) for (const g of res.groups) map.set(JSON.stringify(g.key), g.values);
      if (signal.aborted) return;
      const st = this.views.get(viewId);
      if (st) this.views.set(viewId, { ...st, summaries: map });
    } catch (e) {
      if (!signal.aborted) toastError(e);
    }
  }

  /** Views on screen; only they are queried again after changes (the others query when they are opened). */
  private shown = new Map<string, number>();

  /** Marks a view as on screen until the returned function is called. */
  showView(viewId: string): () => void {
    this.shown.set(viewId, (this.shown.get(viewId) ?? 0) + 1);
    return () => {
      const n = (this.shown.get(viewId) ?? 1) - 1;
      if (n > 0) this.shown.set(viewId, n);
      else {
        this.viewSearch.delete(viewId);
        this.viewRange.delete(viewId);
        this.shown.delete(viewId);
        this.cancelView(viewId);
        this.views.delete(viewId);
        this.unscheduled.delete(viewId);
      }
    };
  }

  private scheduleRequery(tableId: string, delay = 250) {
    for (const [viewId] of this.views) {
      const v = this.view(viewId);
      if (!v || v.tableId !== tableId || !this.shown.has(viewId)) continue;
      this.cancelView(viewId);
      this.requeryTimers.set(viewId, setTimeout(() => this.queryView(viewId), delay));
    }
  }

  /**
   * Fetches the cached rows of a table again and swaps them in, so an open record or a typed draft stays mounted.
   * Returns false when too many are cached; the caller then drops the cache instead.
   */
  private refreshRows(tableId: string): boolean {
    const cache = this.cache(tableId);
    const ids = [...cache.keys()];
    if (ids.length > 1000) return false;
    const signal = this.readSignal(tableId);
    for (let i = 0; i < ids.length; i += FETCH_CHUNK) {
      this.read<Row[]>(`/api/bases/${this.baseId}/rows/get`, { tableId, ids: ids.slice(i, i + FETCH_CHUNK) }, signal)
        .then(rows => {
          if (signal.aborted || cache !== this.rows.get(tableId)) return;
          this.putRows(tableId, rows);
        })
        .catch(() => undefined);
    }
    return true;
  }

  /** Fetches rows that are not cached yet; safe to call on every scroll. */
  ensureRows(tableId: string, ids: number[]) {
    if (this.closed) return;
    const m = this.cache(tableId);
    let flying = this.inflight.get(tableId);
    if (!flying) this.inflight.set(tableId, (flying = new Set()));
    const need = [...new Set(ids)].filter(id => !m.has(id) && !flying!.has(id));
    if (!need.length) return;
    const signal = this.readSignal(tableId);
    for (const id of need) flying.add(id);
    for (let i = 0; i < need.length; i += FETCH_CHUNK) {
      const chunk = need.slice(i, i + FETCH_CHUNK);
      this.read<Row[]>(`/api/bases/${this.baseId}/rows/get`, { tableId, ids: chunk }, signal)
        .then(rows => {
          if (m !== this.rows.get(tableId) || flying !== this.inflight.get(tableId)) return;
          this.putRows(tableId, rows);
        })
        .catch(error => { if (!signal.aborted) toastError(error); })
        .finally(() => chunk.forEach(id => flying!.delete(id)));
    }
  }

  private applyResult(res: MutationResult) {
    for (const ch of res.changes) this.putRows(ch.tableId, ch.rows);
    for (const d of res.deleted) this.removeIds(d.tableId, d.ids);
    if (res.schema) this.setSchema(res.schema);
    for (const t of new Set([...res.changes.map(c => c.tableId), ...res.deleted.map(d => d.tableId)])) this.dataChanged(t);
  }

  /** Called with a table id whenever rows of that table change: anyone's writes, recomputes, reloads. */
  onData(fn: (tableId: string) => void): () => void {
    this.dataListeners.add(fn);
    return () => {
      this.dataListeners.delete(fn);
    };
  }

  /** Called when automations of this base change (editors refetch their list). */
  onAutomations(fn: () => void): () => void {
    this.autoListeners.add(fn);
    return () => {
      this.autoListeners.delete(fn);
    };
  }

  private dataChanged(tableId: string) {
    for (const l of this.dataListeners) l(tableId);
  }

  dashboards(): Dashboard[] {
    return [...(this.schema.dashboards ?? [])].sort((a, b) => (a.ord < b.ord ? -1 : 1));
  }

  dashboard(id: string): Dashboard | undefined {
    return this.schema.dashboards?.find(d => d.id === id);
  }

  aggregate(tableId: string, input: AggregateInput): Promise<AggregateResult> {
    return this.read<AggregateResult>(`/api/bases/${this.baseId}/aggregate`, { tz: localZone(), ...input, tableId });
  }

  aggregateRecords(tableId: string, input: AggregateInput, key: GroupKey[]): Promise<{ ids: number[]; truncated: boolean }> {
    return this.read(`/api/bases/${this.baseId}/aggregate/records`, { tz: localZone(), ...input, tableId, key });
  }

  /** One chain of linked records from a record to one of its path lookup results, start first; null when there is none. */
  async explainPath(fieldId: string, rowId: number, targetId: number): Promise<{ tableId: string; id: number; t: string; fieldId?: string }[] | null> {
    return (await this.read<{ path: { tableId: string; id: number; t: string; fieldId?: string }[] | null }>(`/api/bases/${this.baseId}/paths/explain`, { fieldId, rowId, targetId })).path;
  }

  private removeIds(tableId: string, ids: number[]) {
    const gone = new Set(ids);
    this.cancelReads(tableId);
    this.scheduleRequery(tableId);
    for (const id of ids) this.rows.remove(tableId, id);
    this.touchRows(tableId);
    for (const [viewId, st] of this.views) {
      if (this.view(viewId)?.tableId !== tableId) continue;
      if (st.grid) continue;
      const keep = st.ids.map((id, i) => [id, i] as const).filter(([id]) => !gone.has(id));
      this.views.set(viewId, {
        ...st,
        ids: keep.map(([id]) => id),
        total: st.total === undefined ? undefined : st.total - (st.ids.length - keep.length),
        groups: st.groups ? keep.map(([, i]) => st.groups![i]) : undefined,
        groupKeys: st.groupKeys ? keep.map(([, i]) => st.groupKeys![i]!) : undefined,
      });
    }
  }

  private invalidateTable(tableId: string) {
    this.rows.delete(tableId);
    this.cancelReads(tableId);
    this.touchRows(tableId);
    for (const id of this.views.keys()) {
      if (this.view(id)?.tableId !== tableId) continue;
      this.cancelView(id);
      // Preserve the scroll extent while the replacement query runs.
      const current = this.views.get(id)!;
      this.views.set(id, { ...(current.grid ? current : { ids: current.ids }), loading: true });
      this.unscheduled.delete(id);
    }
    this.scheduleRequery(tableId, 0);
    this.dataChanged(tableId);
  }

  async snapshots(tableId: string, ids: number[]) {
    const rows = new Map<number, Row>();
    const missing: number[] = [];
    for (const id of new Set(ids)) {
      const row = this.rows.read(tableId, id);
      if (row) rows.set(id, row);
      else missing.push(id);
    }
    for (let i = 0; i < missing.length; i += FETCH_CHUNK) {
      const chunk = missing.slice(i, i + FETCH_CHUNK);
      const fetched = await this.read<Row[]>(`/api/bases/${this.baseId}/rows/get`, { tableId, ids: chunk });
      for (const row of fetched) rows.set(row.id, row);
    }
    if (ids.some(id => rows.get(id)?.revision === undefined)) throw new Error("Record unavailable. Refresh and try again.");
    return rows;
  }

  private async rowOp(op: RowOp): Promise<MutationResult> {
    this.lifetime.signal.throwIfAborted();
    const optimistic = op.op === "update" && !op.typecast ? op.updates : [];
    const finish = this.pending.begin(op.tableId, optimistic);
    if (optimistic.length) this.touchRows(op.tableId);
    const res = await post<MutationResult>(`/api/bases/${this.baseId}/rows`, { ...op, clientId: this.clientId }, this.lifetime.signal).catch(error => {
      if (!this.closed && error instanceof ApiError && [401, 403].includes(error.status)) void this.refreshMetadata();
      if (!this.closed) this.invalidateTable(op.tableId);
      throw error;
    }).finally(finish);
    this.lifetime.signal.throwIfAborted();
    this.applyResult(res);
    if (optimistic.length && !res.changes.some(change => change.tableId === op.tableId)) this.touchRows(op.tableId);
    // Own writes are not echoed back. Replace the snapshot before resolving more grid offsets.
    for (const [viewId] of this.views) {
      const v = this.view(viewId);
      if (v?.tableId === op.tableId && (this.requests.has(viewId) || v.type === "grid")) {
        this.cancelView(viewId);
        this.requeryTimers.set(viewId, setTimeout(() => this.queryView(viewId), 250));
      }
    }
    return res;
  }

  /**
   * Edits cells. Values must already be in stored form unless typecast is set (paste, CSV),
   * in which case the server converts them and the cache waits for its answer.
   */
  async updateCells(tableId: string, updates: { id: number; cells: Cells; revision?: number }[], opts: { typecast?: boolean; undo?: boolean; label?: string; onChanged?: () => void; onSaved?: () => void } = {}) {
    if (!updates.length) return;
    const original = await this.snapshots(tableId, updates.map(u => u.id)).catch(toastError);
    if (!original) return;
    const guarded = updates.map(u => ({ ...u, revision: u.revision ?? original.get(u.id)!.revision! }));
    if (this.closed) return;
    try {
      const res = await this.rowOp({ op: "update", tableId, updates: guarded, typecast: opts.typecast });
      const changed = new Map(res.changes.find(c => c.tableId === tableId)?.rows.map(r => [r.id, r] as const));
      const edits = updates.flatMap(({ id, cells }) => {
        const prev = original.get(id)!;
        const next = changed.get(id);
        if (!next) return [];
        const before: Cells = {}, after: Cells = {};
        for (const key of Object.keys(cells)) {
          if (JSON.stringify(prev.cells[key]) === JSON.stringify(next.cells[key])) continue;
          before[key] = prev.cells[key] ?? null;
          after[key] = next.cells[key] ?? null;
        }
        return Object.keys(before).length ? [{ id, before, after, revision: next.revision! }] : [];
      });
      if (opts.undo !== false && edits.length && !this.closed) {
        // Only advance the guard with the response to this undo or redo, never a live cache value.
        const apply = async (side: "before" | "after") => {
          const updates = edits.map(e => ({ id: e.id, cells: e[side], revision: e.revision }));
          const result = await this.rowOp({ op: "update", tableId, updates, ...(side === "before" ? { reason: "undo" as const } : {}) });
          const rows = new Map(result.changes.find(c => c.tableId === tableId)?.rows.map(r => [r.id, r] as const));
          for (const edit of edits) edit.revision = rows.get(edit.id)?.revision ?? edit.revision;
        };
        this.history.push({ label: opts.label ?? "Edit", undo: () => apply("before"), redo: () => apply("after") });
      }
      if (edits.length && !this.closed) opts.onChanged?.();
      // A successful no-op also completes an explicit save.
      if (!this.closed) opts.onSaved?.();
    } catch (e) {
      toastError(e);
    }
  }

  /** Creates rows and places them in open views right after `afterId` (or at the end). */
  async createRows(tableId: string, rows: { cells?: Cells }[], opts: { afterId?: number; beforeId?: number; typecast?: boolean; undo?: boolean } = {}): Promise<Row[]> {
    try {
      const res = await this.rowOp({ op: "create", tableId, rows, afterId: opts.afterId, beforeId: opts.beforeId, typecast: opts.typecast });
      const created = (res.changes.find(c => c.tableId === tableId)?.rows ?? []).filter(r => !this.knownIds(tableId).has(r.id)).slice(0, rows.length);
      this.insertIds(tableId, created.map(r => r.id), opts.afterId ?? null, opts.beforeId ?? null);
      if (opts.undo !== false && created.length) {
        const { remove, restore } = this.recordActions(tableId, created);
        this.history.push({ label: "Create", undo: () => remove(true), redo: restore });
      }
      return created;
    } catch (e) {
      toastError(e);
      return [];
    }
  }

  private knownIds(tableId: string): Set<number> {
    const s = new Set<number>();
    for (const [viewId, st] of this.views) if (this.view(viewId)?.tableId === tableId) for (const id of st.ids) s.add(id);
    return s;
  }

  private insertIds(tableId: string, ids: number[], afterId: number | null, beforeId: number | null) {
    for (const [viewId, st] of this.views) {
      if (this.view(viewId)?.tableId !== tableId) continue;
      if (st.grid) continue;
      const list = st.ids.filter(id => !ids.includes(id));
      let at = list.length;
      if (afterId !== null && list.includes(afterId)) at = list.indexOf(afterId) + 1;
      else if (beforeId !== null && list.includes(beforeId)) at = list.indexOf(beforeId);
      list.splice(at, 0, ...ids);
      const groups = st.groups ? [...st.groups] : undefined;
      if (groups) groups.splice(at, 0, ...ids.map(() => null));
      const groupKeys = st.groupKeys ? [...st.groupKeys] : undefined;
      if (groupKeys) groupKeys.splice(at, 0, ...ids.map(() => (groupKeys[at - 1] ?? groupKeys[at] ?? []).slice()));
      this.views.set(viewId, { ...st, ids: list, total: st.total === undefined ? undefined : st.total + (list.length - st.ids.length), groups, groupKeys });
    }
  }

  private recordActions(tableId: string, records: Row[]) {
    const ids = records.map(r => r.id);
    const revisions = Object.fromEntries(records.map(r => [r.id, r.revision!]));
    // Activity labels an undone create as an undo; restoring a deletion is labelled by the server.
    const remove = async (undo = false) => {
      await this.rowOp({ op: "delete", tableId, ids, revisions, ...(undo ? { reason: "undo" as const } : {}) });
    };
    const restore = async () => {
      const rows = ids.map(id => ({ id, restoreRevision: revisions[id] }));
      const res = await this.rowOp({ op: "create", tableId, rows });
      for (const row of res.changes.find(c => c.tableId === tableId)?.rows ?? []) revisions[row.id] = row.revision!;
      this.scheduleRequery(tableId, 0);
    };
    return { remove, restore };
  }

  async deleteRows(tableId: string, ids: number[], opts: { undo?: boolean } = {}) {
    if (!ids.length) return;
    try {
      const snapshot = await this.snapshots(tableId, ids);
      const { remove, restore } = this.recordActions(tableId, [...snapshot.values()]);
      await remove();
      if (opts.undo !== false) {
        this.history.push({
          label: ids.length === 1 ? "Delete record" : `Delete ${ids.length} records`,
          undo: restore,
          redo: remove,
        });
      }
    } catch (e) {
      toastError(e);
      this.scheduleRequery(tableId, 0);
    }
  }

  async moveRow(viewId: string, id: number, toIndex: number) {
    const v = this.view(viewId);
    const st = this.views.get(viewId);
    if (!v || !st) return;
    const from = st.ids.indexOf(id);
    if (from < 0) return;
    const list = st.ids.filter(x => x !== id);
    list.splice(toIndex, 0, id);
    let groups = st.groups;
    if (groups) {
      groups = [...groups];
      const [g] = groups.splice(from, 1);
      groups.splice(toIndex, 0, g ?? null);
    }
    let groupKeys = st.groupKeys;
    if (groupKeys) {
      groupKeys = [...groupKeys];
      const [k] = groupKeys.splice(from, 1);
      groupKeys.splice(toIndex, 0, k ?? []);
    }
    const afterId = toIndex > 0 ? list[toIndex - 1] : null;
    const beforeId = toIndex < list.length - 1 ? list[toIndex + 1] : null;
    const prevAfter = from > 0 ? st.ids[from - 1] : null;
    const prevBefore = from < st.ids.length - 1 ? st.ids[from + 1] : null;
    this.views.set(viewId, { ...st, ids: list, groups, groupKeys });
    return this.moveBetween(v, id, afterId, beforeId, prevAfter, prevBefore);
  }

  async moveBetween(v: View, id: number, afterId: number | null, beforeId: number | null, prevAfter: number | null, prevBefore: number | null) {
    try {
      let revision = (await this.snapshots(v.tableId, [id])).get(id)!.revision!;
      const move = async (afterId: number | null, beforeId: number | null) => {
        const result = await this.rowOp({ op: "move", tableId: v.tableId, id, afterId, beforeId, revision });
        revision = result.changes.find(c => c.tableId === v.tableId)!.rows.find(row => row.id === id)!.revision!;
        this.scheduleRequery(v.tableId, 0);
      };
      await move(afterId, beforeId);
      this.history.push({ label: "Move", undo: () => move(prevAfter, prevBefore), redo: () => move(afterId, beforeId) });
    } catch (e) {
      toastError(e);
      this.scheduleRequery(v.tableId, 0);
    }
  }

  undo() { return this.history.run("undo").catch(toastError); }
  redo() { return this.history.run("redo").catch(toastError); }

  /** Records of a table matching a search, for link pickers. */
  async searchRecords(tableId: string, search: string, limit = 50): Promise<{ id: number; t: string }[]> {
    const t = this.table(tableId);
    if (!t) return [];
    const res = await this.read<{ ids: number[]; rows: Row[] }>(`/api/bases/${this.baseId}/query`, { tableId, search, limit });
    return res.rows.map(r => ({ id: r.id, t: primaryText(this, tableId, r) }));
  }

  async uploadAttachment(file: File) {
    const { uploadFile } = await import("../api");
    return uploadFile(`/api/bases/${this.baseId}/attachments`, file);
  }

  // ---------- schema ----------

  async schemaOp(op: SchemaOp): Promise<{ schema: Schema; id?: string }> {
    if (!this.canEditSchema) throw new Error("Schema access required");
    const res = await post<{ schema: Schema; id?: string }>(`/api/bases/${this.baseId}/schema`, { ...op, clientId: this.clientId }, this.lifetime.signal);
    this.lifetime.signal.throwIfAborted();
    this.setSchema(res.schema);
    return res;
  }

  /** Optimistically updates a view's config; widths and similar are saved with a short delay. */
  updateViewConfig(viewId: string, patch: Partial<ViewConfig>, delay = 0) {
    const v = this.view(viewId);
    if (!v) return;
    const next = { ...v, config: { ...v.config, ...patch } };
    const requery = ["filters", "sorts", "groupFieldId", "groups", "summaries", "dateFieldId", "endDateFieldId", "durationFieldId"].some(k => k in patch);
    this.schema = { ...this.schema, views: this.schema.views.map(x => (x.id === viewId ? next : x)) };
    this.emit();
    if (requery) this.queryView(viewId);
    if (!this.canEditSchema) return;
    const edit = ++this.editSeq;
    this.viewEdits.set(viewId, edit);
    clearTimeout(this.viewSaveTimers.get(viewId));
    this.viewSaveTimers.set(
      viewId,
      setTimeout(() => {
        const current = this.view(viewId);
        if (!current) return;
        post(`/api/bases/${this.baseId}/schema`, { op: "updateView", viewId, patch: { config: current.config, replace: true }, clientId: this.clientId }, this.lifetime.signal)
          .catch(toastError)
          .finally(() => {
            // Later edits keep the view marked until their own save settles.
            if (this.viewEdits.get(viewId) === edit) this.viewEdits.delete(viewId);
          });
      }, delay),
    );
  }

  private setSchema(schema: Schema) {
    if (this.closed || schema.version < this.schema.version) return;
    // Echoes of earlier saves must not overwrite view settings changed since; keep the local config until saved.
    if (this.viewEdits.size) {
      const local = new Map(this.schema.views.map(v => [v.id, v.config]));
      schema = { ...schema, views: schema.views.map(v => (this.viewEdits.has(v.id) && local.has(v.id) ? { ...v, config: local.get(v.id)! } : v)) };
    }
    const before = new Map(this.schema.views.map(v => [v.id, viewQueryKey(v)]));
    const fieldsBefore = JSON.stringify(this.schema.fields.map(f => [f.id, f.type, f.options]));
    this.schema = schema;
    for (const tableId of this.rows.keys()) {
      if (this.table(tableId)) continue;
      this.cancelReads(tableId);
      this.rows.delete(tableId);
      this.touchRows(tableId);
    }
    for (const [viewId] of this.views) {
      const v = this.view(viewId);
      if (!v) {
        this.cancelView(viewId);
        this.views.delete(viewId);
        this.unscheduled.delete(viewId);
      }
      else if (before.get(viewId) !== viewQueryKey(v)) this.queryView(viewId);
    }
    if (fieldsBefore !== JSON.stringify(schema.fields.map(f => [f.id, f.type, f.options]))) {
      // Field changes can rewrite cells (conversions, recomputes); refresh what is on screen.
      for (const t of schema.tables) this.scheduleRequery(t.id, 50);
    }
    this.emit();
  }

  // ---------- realtime ----------

  private onMessage(msg: ServerMessage) {
    switch (msg.type) {
      case "sync": {
        if (msg.schema) this.setSchema(msg.schema);
        const tables = msg.reset ? new Set([...this.rows.keys(), ...this.schema.tables.map(t => t.id)]) : msg.tables;
        for (const tableId of tables) this.invalidateTable(tableId);
        return;
      }
      case "rows": {
        const own = msg.clientId === this.clientId;
        if (own) return;
        this.putRows(msg.tableId, msg.rows);
        const known = this.knownIds(msg.tableId);
        const hasNew = msg.rows.some(r => !known.has(r.id));
        const filtered = [...this.views.keys()].some(id => {
          const v = this.view(id);
          return v?.tableId === msg.tableId && (v.config.filters?.conditions.length || v.config.sorts?.length || v.type === "grid" || v.type === "kanban" || v.type === "calendar" || v.type === "timeline" || v.config.groups?.length || this.viewSearch.get(id));
        });
        if (hasNew || filtered) this.scheduleRequery(msg.tableId);
        this.dataChanged(msg.tableId);
        return;
      }
      case "deleted":
        if (msg.clientId === this.clientId) return;
        this.removeIds(msg.tableId, msg.ids);
        this.dataChanged(msg.tableId);
        return;
      case "reload":
        if (msg.keep && this.refreshRows(msg.tableId)) {
          this.scheduleRequery(msg.tableId, 100);
          this.dataChanged(msg.tableId);
          return;
        }
        this.invalidateTable(msg.tableId);
        return;
      case "schema":
        if (msg.clientId === this.clientId && msg.schema.version <= this.schema.version) return;
        this.setSchema(msg.schema);
        return;
      case "automations":
        for (const l of this.autoListeners) l();
        return;
      case "comments":
        for (const l of this.commentListeners) l(msg.tableId, msg.rowId);
        return;
      case "notification":
        void refreshUnread();
        return;
      case "jobs":
        this.schema = { ...this.schema, jobs: msg.jobs };
        this.emit();
        return;
      case "aiProgress":
        this.aiProgress = new Map(msg.progress.map(p => [p.fieldId, p]));
        this.emit();
        return;
    }
  }

  // ---------- comments and activity ----------

  /** Called when someone changes a record's comments; returns the unsubscribe function. */
  onComments(listener: (tableId: string, rowId: number) => void) {
    this.commentListeners.add(listener);
    return () => void this.commentListeners.delete(listener);
  }

  private recordPath(tableId: string, rowId: number) {
    return `/api/bases/${this.baseId}/records/${encodeURIComponent(tableId)}/${rowId}`;
  }

  comments(tableId: string, rowId: number, before?: number) {
    return get<{ comments: RecordComment[]; next: number | null; total: number }>(`${this.recordPath(tableId, rowId)}/comments${before ? `?before=${before}` : ""}`);
  }

  addComment(tableId: string, rowId: number, body: string, parentId?: number | null) {
    return post<{ comment: RecordComment }>(`${this.recordPath(tableId, rowId)}/comments`, { body, parentId: parentId ?? null });
  }

  editComment(id: number, body: string) {
    return api<{ comment: RecordComment }>("PATCH", `/api/bases/${this.baseId}/comments/${id}`, { body });
  }

  deleteComment(id: number) {
    return api<{ comment: RecordComment }>("DELETE", `/api/bases/${this.baseId}/comments/${id}`);
  }

  activity(tableId: string, rowId: number, before?: number) {
    return get<{ entries: ActivityEntry[]; next: number | null }>(`${this.recordPath(tableId, rowId)}/activity${before ? `?before=${before}` : ""}`);
  }

  mentionable(query: string) {
    return get<{ people: { id: string; name: string; email: string }[] }>(`/api/bases/${this.baseId}/mentionable?q=${encodeURIComponent(query)}`);
  }

  /** The signed-in person, for comment authorship. */
  get me() { return this.info.me; }

  /** Workspace admins and owners may delete anyone's comment. */
  get moderator() { return can(this.info.role, "members"); }

  // ---------- AI fields ----------

  /** Fields with queued AI cells, by field id. */
  aiProgress = new Map<string, AiProgress>();

  aiGenerate(tableId: string, fieldId: string, input: { rowIds?: number[]; missingOnly?: boolean } = {}) {
    return post<{ queued: number }>(`/api/bases/${this.baseId}/tables/${tableId}/ai/${fieldId}/generate`, input);
  }

  aiStop(tableId: string, fieldId: string) {
    return post(`/api/bases/${this.baseId}/tables/${tableId}/ai/${fieldId}/stop`, {});
  }

  aiStatus(tableId: string, fieldId: string) {
    return get<{ queued: number; done: number; total: number; errors: { rowId: number; error: string }[]; missing: number; broken: string | null }>(`/api/bases/${this.baseId}/tables/${tableId}/ai/${fieldId}`);
  }

  aiPreview(tableId: string, rowId: number, field: { type: FieldType; options: FieldOptions }) {
    return post<{ answer: string; value: unknown; error?: string; prompt: string; cut: boolean }>(`/api/bases/${this.baseId}/ai/preview`, { tableId, rowId, field });
  }

  sendCursor(tableId?: string, rowId?: number, fieldId?: string) {
    this.sync.sendCursor(tableId, rowId, fieldId);
  }
}

export function primaryText(client: BaseClient, tableId: string, row: Row): string {
  const t = client.table(tableId);
  const f = t && client.field(t.primaryFieldId);
  if (!f) return "";
  const v = f.type === "autonumber" ? row.id : f.type === "createdTime" ? row.createdAt : f.type === "modifiedTime" ? row.updatedAt : row.cells[f.id];
  return displayCell(f, v, { userName: id => client.memberName(id) });
}

function viewQueryKey(v: View): string {
  const c = v.config;
  return JSON.stringify([c.filters ?? null, c.sorts ?? null, v.type === "kanban" ? c.groupFieldId ?? null : null, v.type === "grid" ? [c.groups ?? null, c.summaries ?? null] : null, c.dateFieldId ?? null, c.endDateFieldId ?? null, c.durationFieldId ?? null]);
}

export function useBase(client: BaseClient): number {
  useEffect(() => client.trackRender("metadata"));
  return useSyncExternalStore(client.subscribe, client.getVersion);
}

export function useChannel(channel: Channel) {
  return useSyncExternalStore(channel.subscribe, channel.snapshot);
}

export function useRecords(client: BaseClient, tableId: string, viewId?: string) {
  useEffect(() => client.trackRender(`records:${viewId ?? tableId}`));
  const version = useChannel(client.tableChannel(tableId));
  useChannel(client.viewChannel(viewId ?? ""));
  return version;
}
