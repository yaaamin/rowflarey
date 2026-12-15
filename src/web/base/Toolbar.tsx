import { Combobox } from "../Combobox";
// View toolbar: hide fields, filter, sort, row height, search, export.
import { useEffect, useRef, useState } from "react";
import type { FilterSpec, GroupLevel, SortSpec, View } from "../../shared/types";
import { type BaseClient, useChannel } from "./client";
import { del, get, post } from "../api";
import { toast, toastError } from "../toast";
import { Button, confirmDialog, copyText, FieldIcon, Icon, Popover, Spinner } from "../ui";
import { FilterEditor } from "./FilterEditor";
import { usePreference } from "../preferences";

export function useRowHeight(client: BaseClient, view: View) {
  const [height, setHeight] = usePreference(`${client.info.me.id}:${client.baseId}:${view.id}:height`, view.config.rowHeight ?? "short");
  return [height === "medium" || height === "tall" ? height : "short", setHeight] as const;
}

export function ViewToolbar({ client, view, search, setSearch, onAddRecord }: { client: BaseClient; view: View; search: string; setSearch: (s: string) => void; onAddRecord?: () => void }) {
  const [open, setOpen] = useState<null | { kind: "hide" | "filter" | "sort" | "height" | "group" | "share"; anchor: HTMLElement }>(null);
  const [height, setHeight] = useRowHeight(client, view);
  const filters = view.config.filters?.conditions.length ?? 0;
  const sorts = view.config.sorts?.length ?? 0;
  const hidden = view.config.hidden?.length ?? 0;
  useChannel(client.viewChannel(view.id));
  const st = client.viewState(view.id);
  const count = st?.total;
  const toggle = (kind: "hide" | "filter" | "sort" | "height" | "group" | "share") => (e: React.MouseEvent<HTMLButtonElement>) => {
    // React clears currentTarget after dispatch; state updaters can run later,
    // especially when an outside mousedown has just dismissed another panel.
    const anchor = e.currentTarget;
    setOpen(o => (o?.kind === kind ? null : { kind, anchor }));
  };
  const showGridTools = view.type !== "form";
  return (
    <div className="toolbar">
      {showGridTools && (
        <>
          {onAddRecord && client.writable && <Button small variant="primary" icon="plus" onClick={onAddRecord}>Record</Button>}
          {view.type === "grid" && <Button small variant="ghost" icon="eye" className={hidden ? "active" : ""} onClick={toggle("hide")}>{hidden ? `${hidden} hidden` : "Hide fields"}</Button>}
          <Button small variant="ghost" icon="filter" className={filters ? "active" : ""} onClick={toggle("filter")}>{filters ? `${filters} filter${filters > 1 ? "s" : ""}` : "Filter"}</Button>
          <Button small variant="ghost" icon="sort" className={sorts ? "active" : ""} onClick={toggle("sort")}>{sorts ? `Sorted by ${sorts}` : "Sort"}</Button>
          {view.type === "grid" && <Button small variant="ghost" icon="table" className={view.config.groups?.length ? "active" : ""} onClick={toggle("group")}>{view.config.groups?.length ? `Grouped by ${view.config.groups.length}` : "Group"}</Button>}
          {view.type === "grid" && <Button small variant="ghost" icon="rowHeight" onClick={toggle("height")} aria-label="Row height on this device" title="Row height on this device" />}
          <div className="grow" />
          {st?.pageStart !== undefined && (st.nextCursor || st.pageStart > 0) ? (
            <>
              {st.pageStart > 0 && <Button small variant="ghost" disabled={st.loading} onClick={() => client.queryView(view.id)}>First page</Button>}
              <span className="muted small toolbar-count">
                {st.pageStart + 1} to {st.pageStart + st.ids.length}{count !== undefined ? ` of ${count.toLocaleString()}` : st.countPending ? ", counting..." : ""}
              </span>
              {st.nextCursor && <Button small variant="ghost" disabled={st.loading} onClick={() => client.loadMore(view.id)}>Next page</Button>}
            </>
          ) : st?.nextCursor ? (
            <Button small variant="ghost" disabled={st.loading} onClick={() => client.loadMore(view.id)}>
              {st.loading ? "Loading..." : "Load more"} · {st.ids.length.toLocaleString()} loaded{st.countPending ? ", counting..." : count !== undefined ? ` of ${count.toLocaleString()}` : ""}
            </Button>
          ) : count !== undefined && <span className="muted small toolbar-count">{count.toLocaleString()} record{count === 1 ? "" : "s"}</span>}
          <SearchBox value={search} onChange={setSearch} />
          <Button small variant="ghost" icon="link" onClick={toggle("share")}>Share view</Button>
          <a className="btn btn-sm btn-ghost" href={`/api/bases/${client.baseId}/export.csv?tableId=${view.tableId}&viewId=${view.id}&name=${encodeURIComponent(client.table(view.tableId)?.name ?? "export")}`} aria-label="Download CSV" title="Download CSV">
            <Icon name="download" size={14} />
          </a>
        </>
      )}
      {open?.kind === "hide" && <HidePanel client={client} view={view} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {open?.kind === "filter" && <FilterPanel client={client} view={view} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {open?.kind === "sort" && <SortPanel client={client} view={view} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {open?.kind === "share" && <SharePanel client={client} view={view} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {open?.kind === "group" && <GroupPanel client={client} view={view} anchor={open.anchor} onClose={() => setOpen(null)} />}
      {open?.kind === "height" && (
        <Popover anchor={open.anchor} onClose={() => setOpen(null)} className="menu">
          {(["short", "medium", "tall"] as const).map(h => (
            <button key={h} className="menu-item" onClick={() => { setHeight(h); setOpen(null); }}>
              {height === h ? <Icon name="check" size={14} /> : <span style={{ width: 14 }} />} {h[0].toUpperCase() + h.slice(1)}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}

/** The view's read-only link: anyone with it sees the view's records and visible fields, without signing in. */
function SharePanel({ client, view, anchor, onClose }: { client: BaseClient; view: View; anchor: HTMLElement; onClose: () => void }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const path = `/api/bases/${client.baseId}/views/${view.id}/share`;
  useEffect(() => {
    get<{ url: string | null }>(path).then(r => setUrl(r.url), e => (toastError(e), setUrl(null)));
  }, [path]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const create = () => run(async () => setUrl((await post<{ url: string }>(path, {})).url));
  const disable = () => {
    if (!confirmDialog("Disable this link? People who have it will no longer see this view.")) return;
    run(async () => {
      await del(path);
      setUrl(null);
    });
  };
  return (
    <Popover anchor={anchor} onClose={onClose} width={360} align="end">
      <div className="share-panel">
        <div className="share-panel-title">Read-only link</div>
        <div className="muted small">
          {client.info.restricted ? "Public links are paused while this base is restricted." : url ? "Anyone with this link can see this view's records and visible fields, without an account. They cannot edit anything." : "Create a link so anyone can see this view without an account. Hidden fields and filtered-out records stay private."}
        </div>
        {url === undefined ? (
          <Spinner size={14} />
        ) : url ? (
          <>
            <input className="input" readOnly value={url} onFocus={e => e.currentTarget.select()} aria-label="View link" />
            <div className="row">
              <Button small icon="copy" onClick={() => { copyText(url); toast("Link copied"); }}>Copy</Button>
              <Button small icon="expand" onClick={() => window.open(url, "_blank", "noopener")}>Open</Button>
              <div className="grow" />
              {client.canEditSchema && <Button small variant="danger" disabled={busy} onClick={disable}>Disable link</Button>}
            </div>
          </>
        ) : client.canEditSchema && !client.info.restricted ? (
          <Button small variant="primary" icon="link" disabled={busy} onClick={create}>Create link</Button>
        ) : (
          !client.info.restricted && <div className="muted small">Creator access is required to create a link.</div>
        )}
      </div>
    </Popover>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    setDraft(value);
    return () => clearTimeout(timer.current);
  }, [value]);
  return (
    <label className="search-box">
      <Icon name="search" size={14} />
      <input
        value={draft}
        aria-label="Search records"
        placeholder="Search"
        onChange={e => {
          setDraft(e.target.value);
          clearTimeout(timer.current);
          const v = e.target.value;
          timer.current = setTimeout(() => onChange(v), 250);
        }}
        onKeyDown={e => e.key === "Escape" && (clearTimeout(timer.current), setDraft(""), onChange(""))}
      />
    </label>
  );
}

function HidePanel({ client, view, anchor, onClose }: { client: BaseClient; view: View; anchor: HTMLElement; onClose: () => void }) {
  const primary = client.table(view.tableId)?.primaryFieldId;
  const hidden = new Set(view.config.hidden ?? []);
  const [q, setQ] = useState("");
  const list = client.orderedFields(view).filter(f => f.id !== primary && f.name.toLowerCase().includes(q.toLowerCase()));
  const set = (ids: string[]) => client.updateViewConfig(view.id, { hidden: ids }, 200);
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <input className="input" placeholder="Find a field" value={q} onChange={e => setQ(e.target.value)} autoFocus />
      <div className="toggle-list">
        {list.map(f => (
          <label key={f.id} className="toggle-row">
            <input type="checkbox" checked={!hidden.has(f.id)} onChange={e => set(e.target.checked ? [...hidden].filter(id => id !== f.id) : [...hidden, f.id])} />
            <FieldIcon type={f.type} />
            <span className="grow">{f.name}</span>
          </label>
        ))}
      </div>
      <div className="row">
        <Button small variant="ghost" onClick={() => set(client.fields(view.tableId).filter(f => f.id !== primary).map(f => f.id))}>Hide all</Button>
        <Button small variant="ghost" onClick={() => set([])}>Show all</Button>
      </div>
    </Popover>
  );
}

function FilterPanel({ client, view, anchor, onClose }: { client: BaseClient; view: View; anchor: HTMLElement; onClose: () => void }) {
  const [spec, setSpec] = useState<FilterSpec>(view.config.filters ?? { conjunction: "and", conditions: [] });
  const apply = () => { client.updateViewConfig(view.id, { filters: spec }); onClose(); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={560}>
      <FilterEditor fields={client.fields(view.tableId)} spec={spec} onChange={next => setSpec(next)} emptyText="No filters applied to this view." />
      <ViewActions shared={client.canEditSchema} apply={apply} cancel={onClose} />
    </Popover>
  );
}

function SortPanel({ client, view, anchor, onClose }: { client: BaseClient; view: View; anchor: HTMLElement; onClose: () => void }) {
  const fields = client.fields(view.tableId).filter(f => f.type !== "pathLookup");
  const [sorts, set] = useState<SortSpec[]>(view.config.sorts ?? []);
  return (
    <Popover anchor={anchor} onClose={onClose} width={420}>
      {sorts.length === 0 && <p className="muted small" style={{ margin: "4px 4px 10px" }}>Records are in manual order. Drag rows in the grid to reorder.</p>}
      {sorts.map((s, i) => (
        <div key={i} className="filter-row">
          <Combobox aria-label={`Sort ${i + 1} field`} className="input" value={s.fieldId} onValueChange={value => set(sorts.map((x, j) => (j === i ? { ...x, fieldId: value } : x)))} options={[...(fields.map(f => ({ value: f.id, label: String((f.name) ?? "") })) ?? [])]} />
          <Combobox aria-label={`Sort ${i + 1} direction`} className="input" value={s.dir} onValueChange={value => set(sorts.map((x, j) => (j === i ? { ...x, dir: value as "asc" | "desc" } : x)))} options={[{ value: "asc", label: "First to last" }, { value: "desc", label: "Last to first" }]} />
          <button className="icon-btn" onClick={() => set(sorts.filter((_, j) => j !== i))} aria-label="Remove sort"><Icon name="x" size={14} /></button>
        </div>
      ))}
      <Button small variant="ghost" icon="plus" onClick={() => {
        const unused = fields.find(f => !sorts.some(s => s.fieldId === f.id)) ?? fields[0];
        set([...sorts, { fieldId: unused.id, dir: "asc" }]);
      }} disabled={!fields.length}>Add sort</Button>
      <ViewActions shared={client.canEditSchema} apply={() => { client.updateViewConfig(view.id, { sorts }); onClose(); }} cancel={onClose} />
    </Popover>
  );
}

function ViewActions({ shared, apply, cancel }: { shared: boolean; apply: () => void; cancel: () => void }) {
  return <div className="row view-actions">
    <Button small onClick={cancel}>Cancel</Button>
    <Button small variant="primary" onClick={apply}>{shared ? "Save to shared view" : "Apply for this session"}</Button>
  </div>;
}

const NOT_GROUPABLE = new Set(["attachment", "longText", "autonumber", "button", "pathLookup"]);

function GroupPanel({ client, view, anchor, onClose }: { client: BaseClient; view: View; anchor: HTMLElement; onClose: () => void }) {
  const levels = view.config.groups ?? [];
  const options = client.orderedFields(view).filter(f => !NOT_GROUPABLE.has(f.type));
  const set = (groups: GroupLevel[]) => client.updateViewConfig(view.id, { groups: groups.length ? groups : undefined });
  return (
    <Popover anchor={anchor} onClose={onClose} width={340}>
      {levels.length === 0 && <div className="muted small" style={{ padding: "2px 2px 8px" }}>Group records by up to 3 fields.</div>}
      {levels.map((g, i) => (
        <div key={i} className="filter-row">
          <Combobox aria-label={`Group ${i + 1} field`} className="input" value={g.fieldId} onValueChange={value => set(levels.map((x, j) => (j === i ? { ...x, fieldId: value } : x)))} options={[...(options.map(f => ({ value: f.id, label: String((f.name) ?? "") })) ?? [])]} />
          <Combobox aria-label={`Group ${i + 1} direction`} className="input" value={g.dir} onValueChange={value => set(levels.map((x, j) => (j === i ? { ...x, dir: value as "asc" | "desc" } : x)))} options={[{ value: "asc", label: "First to last" }, { value: "desc", label: "Last to first" }]} />
          <button className="icon-btn" aria-label="Remove group" onClick={() => set(levels.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
        </div>
      ))}
      {levels.length < 3 && options.length > 0 && (
        <Button small variant="ghost" icon="plus" onClick={() => set([...levels, { fieldId: options.find(f => !levels.some(l => l.fieldId === f.id))?.id ?? options[0]!.id, dir: "asc" }])}>Add group</Button>
      )}
    </Popover>
  );
}
