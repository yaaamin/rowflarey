import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Combobox } from "../Combobox";
import { Button, Popover } from "../ui";
import type { View } from "../../shared/types";
import { COMPUTED_TYPES } from "../../shared/types";
import { post } from "../api";
import { toast, toastError } from "../toast";
import { BaseClient, useChannel } from "./client";
import { gridLayout, summaryText } from "./gridGroups";
import type { GridWindows } from "./gridWindows";
import GlideGrid from "./GlideGrid";
import { RecordList } from "./RecordList";
import { useMedia } from "../preferences";

export interface GridHandlers {
  onExpand: (rowId: number) => void;
  onOpenRecord: (tableId: string, id: number) => void;
  onEditField: (fieldId: string, anchor: DOMRect) => void;
  onInsertField: (anchor: DOMRect, position: { afterFieldId?: string; beforeFieldId?: string }) => void;
}

interface GridProps { client: BaseClient; view: View; search: string; handlers: GridHandlers }
export interface GridRendererProps extends GridProps {
  layout: ReturnType<typeof gridLayout>;
  collapsed: Set<string>;
  setCollapsed: (paths: Set<string>) => void;
  jump?: { y: number };
  excluded?: ReadonlySet<number>;
  toggleExcluded: (id: number) => void;
}

export default function GridView({ toolbar, ...props }: GridProps & { toolbar: HTMLDivElement | null }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { client, view, search, handlers } = props;
  useChannel(client.viewChannel(view.id));
  const state = client.viewState(view.id);
  const grid = state?.grid;
  const total = state?.total ?? state?.ids.length ?? 0;
  const narrow = useMedia("(max-width: 600px)");
  const [listOverride, setListOverride] = useState<boolean>();
  const preferList = listOverride ?? narrow;
  const key = `rf-collapsed:${client.info.me.id}:${client.baseId}:${view.id}`;
  const [collapsed, save] = useState(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem(key) ?? "[]")); }
    catch { return new Set<string>(); }
  });
  const layout = useMemo(() => gridLayout(total, state?.outline, collapsed), [total, state?.outline, collapsed]);
  const setCollapsed = (paths: Set<string>) => {
    save(paths);
    try { localStorage.setItem(key, JSON.stringify([...paths])); } catch { /* session only */ }
  };
  const [jump, setJump] = useState<{ y: number }>();
  const number = useRef<HTMLInputElement>(null);
  const [selection, select] = useState<{ grid: GridWindows; excluded: Set<number>; filters: View["config"]["filters"]; search: string }>();
  const [fieldId, setField] = useState("");
  const [busy, setBusy] = useState(false);
  const excluded = grid && selection?.grid === grid && !grid.signal.aborted && selection.search === search ? selection.excluded : undefined;
  const list = preferList && !excluded;
  const writable = client.visibleFields(view).filter(f => !COMPUTED_TYPES.has(f.type) && f.type !== "button");
  const field = writable.find(f => f.id === fieldId);
  const totals = !state?.loading && !state?.error ? state?.summaries?.get("[]") : undefined;
  const summaries = totals ? client.visibleFields(view).flatMap(f => {
    const fn = view.config.summaries?.[f.id];
    if (!fn || !(f.id in totals)) return [];
    return <span key={f.id}>{f.name}: {summaryText(f, fn, totals[f.id]) || "No value"}</span>;
  }) : [];
  useEffect(() => { void client.queryView(view.id, search); }, [client, view.id, search]);
  useEffect(() => { select(undefined); }, [grid, search]);

  function toggleExcluded(id: number) {
    if (!grid || !excluded || !selection) return;
    if (!excluded.has(id) && excluded.size >= 2000) return toast("Exclude at most 2,000 records.", "error");
    const next = new Set(excluded);
    if (!next.delete(id)) next.add(id);
    select({ ...selection, excluded: next });
  }
  function navigate(open: boolean) {
    if (!number.current?.reportValidity() || !grid) return;
    const index = number.current.valueAsNumber - 1;
    setAnchor(null);
    if (open) void grid.resolve([index]).then(([id]) => handlers.onExpand(id), toastError);
    else setJump({ y: layout.displayIndex(index) });
  }
  async function clearField() {
    if (!grid || !selection || !excluded || !field || busy || grid.signal.aborted) return;
    if (!confirm(`Clear "${field.name}" on ${total - excluded.size} matching records, including collapsed groups? Bulk updates cannot be undone.`)) return;
    setBusy(true);
    try {
      const job = await post<{ total: number }>(`/api/bases/${client.baseId}/jobs/bulk`, {
        requestId: crypto.randomUUID(), tableId: view.tableId,
        filters: selection.filters ?? { conjunction: "and", conditions: [] },
        selection: { snapshot: grid.snapshot, expected: total - excluded.size, search: selection.search, exclude: [...excluded] }, cells: { [field.id]: null },
      });
      toast(`Queued ${job.total} records`);
      select(undefined);
    } catch (error) { toastError(error); }
    finally { setBusy(false); }
  }
  return <>
    {toolbar && createPortal(
      <Button small variant="ghost" icon="dots" title="Record actions" aria-label="Record actions" aria-expanded={!!anchor}
        onClick={e => setAnchor(anchor ? null : e.currentTarget)}>
        {excluded && `${total - excluded.size} selected`}
      </Button>, toolbar
    )}
    {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={320}>
    <div className="row grid-navigation" role="group" aria-label="Record navigation">
      <button className="btn btn-sm" aria-pressed={list} disabled={!!excluded} onClick={() => setListOverride(!list)}>Record list</button>
      {!list && <>
      <label>Record <input ref={number} type="number" min={1} max={total} required defaultValue={1} /></label>
      <button className="btn btn-sm" disabled={!total || !grid} onClick={() => navigate(false)}>Go to row</button>
      <button className="btn btn-sm" disabled={!total || !grid} onClick={() => navigate(true)}>Open record</button>
      {client.writable && grid && (excluded ? <>
        <span role="status">{total - excluded.size} selected, including collapsed groups. {excluded.size} excluded.</span>
        <button className="btn btn-sm" onClick={() => {
          if (number.current?.reportValidity()) void grid.resolve([number.current.valueAsNumber - 1]).then(([id]) => toggleExcluded(id), toastError);
        }}>Toggle record exclusion</button>
        <Combobox aria-label="Field to clear" value={fieldId} onValueChange={setField} options={[
          { value: "", label: "Choose field" },
          ...writable.map(f => ({ value: f.id, label: f.name })),
        ]} />
        <button className="btn btn-sm" disabled={busy || !field || total === excluded.size} onClick={clearField}>Clear field</button>
        <button className="btn btn-sm" onClick={() => select(undefined)}>Cancel selection</button>
      </> : <button className="btn btn-sm" disabled={!state?.total || state.loading || grid.signal.aborted} onClick={() => select({ grid, excluded: new Set(), filters: view.config.filters, search })}>Select all matching</button>)}
      </>}
    </div>
    </Popover>}
    {list ? <RecordList key={search} client={client} view={view} onOpen={handlers.onExpand} /> : <GlideGrid {...props} layout={layout} collapsed={collapsed} setCollapsed={setCollapsed} jump={jump} excluded={excluded} toggleExcluded={toggleExcluded} />}
    {summaries.length > 0 && <footer className="grid-summaries" aria-label="View summaries" tabIndex={0}>
      <strong>All matching records</strong>{summaries}
    </footer>}
  </>;
}
