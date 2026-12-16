// The base workspace: header, table tabs, view sidebar, toolbar and the active view.
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dashboard, View, ViewType } from "../../shared/types";
import { BaseClient, useBase, useChannel } from "./client";
import { ViewToolbar } from "./Toolbar";
import GridView, { type GridHandlers } from "./GridView";
import FieldDialog from "./FieldDialog";
import RecordModal from "./RecordModal";
import { ImportAirtable, ImportCsv } from "./Imports";
import { productName } from "../../shared/product";
import { Avatar, Button, DialogPresence, Icon, initials, Logo, Menu, Spinner, type MenuItem } from "../ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useWorkspaceUrl } from "./useWorkspaceUrl";
import { workspaceRoute } from "../router";
import { patch, post } from "../api";
import { toast, toastError } from "../toast";
import { listAutomations } from "../auto/api";
import { useAppearance, useMedia, usePreference } from "../preferences";
import { NotificationBell } from "../NotificationBell";
import "./base.css";

const KanbanView = lazy(() => import("./KanbanView"));
const FormView = lazy(() => import("./FormView"));
const GalleryView = lazy(() => import("./GalleryView"));
const CalendarView = lazy(() => import("./CalendarView"));
const TimelineView = lazy(() => import("./TimelineView"));
const DashboardPage = lazy(() => import("../dash/DashboardPage"));
const AutomationsPage = lazy(() => import("../auto/AutomationsPage"));

const VIEW_ICONS: Record<ViewType, string> = { grid: "grid", kanban: "kanban", form: "form", calendar: "calendar", timeline: "timeline", gallery: "gallery" };
const VIEW_LABELS: Record<ViewType, string> = { grid: "Grid", kanban: "Kanban", form: "Form", calendar: "Calendar", timeline: "Timeline", gallery: "Gallery" };

export default function BasePage({ baseId, tableId, viewId, dashboardId, automations, automationId }: { baseId: string; tableId?: string; viewId?: string; dashboardId?: string; automations?: boolean; automationId?: string }) {
  const navigate = useNavigate();
  const [client, setClient] = useState<BaseClient | null>(null);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);

  useEffect(() => {
    let c: BaseClient | null = null;
    let cancelled = false;
    BaseClient.open(baseId)
      .then(x => {
        if (cancelled) return x.close();
        c = x;
        setClient(x);
        document.title = `${x.info.base.name} | ${productName}`;
      })
      .catch(e => { if (!cancelled) setError({ status: e.status, message: e.message }); });
    return () => {
      cancelled = true;
      document.title = productName;
      c?.close();
    };
  }, [baseId]);

  useEffect(() => {
    if (error?.status === 401) {
      void navigate({ to: "/login", search: { next: location.pathname + location.search }, replace: true });
    }
  }, [error, navigate]);

  if (error) {
    if (error.status === 401) return null;
    return (
      <div className="center-page">
        <div className="card" style={{ padding: 24, maxWidth: 420, textAlign: "center" }}>
          <h2>Cannot open this base</h2>
          <p className="muted">{error.message}</p>
          <Link to="/" className="btn">Back to bases</Link>
        </div>
      </div>
    );
  }
  if (!client || client.baseId !== baseId) return <div className="center-page"><Spinner size={24} /></div>;
  return <BaseShell client={client} tableId={tableId} viewId={viewId} dashboardId={dashboardId} automations={automations} automationId={automationId} />;
}

function BaseShell({ client, tableId: tableParam, viewId: viewParam, dashboardId, automations, automationId }: { client: BaseClient; tableId?: string; viewId?: string; dashboardId?: string; automations?: boolean; automationId?: string }) {
  useBase(client);
  const navigate = useNavigate();
  const routeSearch = workspaceRoute.useSearch();
  const schema = client.schema;
  const table = schema.tables.find(t => t.id === tableParam) ?? schema.tables[0];
  const views = table ? client.viewsOf(table.id) : [];
  const view = views.find(v => v.id === viewParam) ?? views[0];
  const dash = dashboardId ? client.dashboard(dashboardId) : undefined;
  const [dashRecord, setDashRecord] = useState<{ tableId: string; id: number } | null>(null);
  const [search, setSearch] = useState("");
  const [gridTools, setGridTools] = useState<HTMLDivElement | null>(null);
  const expanded = routeSearch.record ?? null;
  const setExpanded = useCallback((id: number | null) => {
    void navigate({ to: ".", search: prev => ({ ...prev, record: id ?? undefined }), replace: true });
  }, [navigate]);
  const [fieldDialog, setFieldDialog] = useState<{ anchor: DOMRect; fieldId?: string; position?: { afterFieldId?: string; beforeFieldId?: string } } | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement | DOMRect; items: (MenuItem | "sep")[] } | null>(null);
  const [dialog, setDialog] = useState<"csv" | "airtable" | null>(() => routeSearch.import ?? null);
  useEffect(() => setDialog(routeSearch.import ?? null), [routeSearch.import]);
  useAppearance(client.info.me.id);
  const scope = `${client.info.me.id}:${client.baseId}`;
  const [favorites, saveFavorites] = usePreference(`${scope}:favorites`, "");
  const starred = new Set(favorites.split(",").filter(Boolean));
  const [viewQuery, setViewQuery] = useState("");
  const viewSearch = useRef<HTMLInputElement>(null);
  useEffect(() => setViewQuery(""), [table?.id]);
  const orderedViews = views.filter(v => v.name.toLowerCase().includes(viewQuery.trim().toLowerCase())).sort((a, b) => Number(starred.has(b.id)) - Number(starred.has(a.id)));
  const [desktopSidebar, saveSidebar] = usePreference(`${scope}:sidebar`, "open");
  const narrow = useMedia("(max-width: 900px)");
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const sidebar = narrow ? mobileSidebar : desktopSidebar === "open";
  const setSidebar = (open: boolean) => narrow ? setMobileSidebar(open) : saveSidebar(open ? "open" : "closed");
  useEffect(() => setMobileSidebar(false), [narrow, table?.id, dashboardId, automations]);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const viewMainRef = useRef<HTMLElement>(null);
  const sidebarLayoutStart = useRef<number | null>(null);
  const sidebarLayoutAnimation = useRef<Animation | null>(null);
  const toggleSidebar = () => {
    // Read the current visual position before changing layout, including any
    // in-flight transform when the user reverses direction quickly.
    sidebarLayoutStart.current = viewMainRef.current?.getBoundingClientRect().left ?? null;
    sidebarLayoutAnimation.current?.cancel();
    setSidebar(!sidebar);
  };
  useLayoutEffect(() => {
    const start = sidebarLayoutStart.current;
    sidebarLayoutStart.current = null;
    const main = viewMainRef.current;
    if (start === null || !main || window.matchMedia("(max-width: 900px), (prefers-reduced-motion: reduce)").matches || !main.animate) return;
    const offset = start - main.getBoundingClientRect().left;
    // FLIP: the canvas resizes once; only its wrapper's transform animates.
    const animation = main.animate([
      { transform: `translateX(${offset}px)` },
      { transform: "translateX(0)" },
    ], { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    sidebarLayoutAnimation.current = animation;
    return () => animation.cancel();
  }, [sidebar]);
  useEffect(() => {
    if (!narrow || !sidebar) return;
    sidebarRef.current?.querySelector<HTMLButtonElement>('.view-link[aria-current="page"]')?.focus();
    return () => sidebarToggleRef.current?.focus();
  }, [sidebar, narrow]);
  const [baseName, setBaseName] = useState(client.info.base.name);

  useWorkspaceUrl({
    baseId: client.baseId, tableParam, viewParam, tableId: table?.id, viewId: view?.id,
    dashboardId, dashboardExists: !!dash, automations,
  });

  useEffect(() => setSearch(""), [view?.id]);
  // Only the view on screen is queried again when its table changes.
  const onScreen = !automations && !dashboardId ? view?.id : undefined;
  useEffect(() => (onScreen ? client.showView(onScreen) : undefined), [client, onScreen]);

  const [autoAlert, setAutoAlert] = useState(false);
  useEffect(() => {
    if (!client.canEditSchema) return;
    const check = () => listAutomations(client.baseId).then(d => setAutoAlert(d.automations.some(a => !!a.disabledReason))).catch(() => undefined);
    check();
    return client.onAutomations(check);
  }, [client]);

  // Undo / redo outside of text inputs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable=true]") && !t.closest(".gdg-wrapper")) return;
      if (document.querySelector("#portal .gdg-overlay-editor, .gdg-growing-entry")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        client.undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        client.redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [client]);

  const handlers: GridHandlers = useMemo(
    () => ({
      onExpand: setExpanded,
      onOpenRecord: (tableId, id) => setDashRecord({ tableId, id }),
      onEditField: (fieldId, anchor) => setFieldDialog({ anchor, fieldId }),
      onInsertField: (anchor, position) => setFieldDialog({ anchor, position }),
    }),
    [setExpanded],
  );

  const go = useCallback((tableId: string, viewId?: string) => viewId
    ? navigate({ to: "/base/$baseId/$tableId/$viewId", params: { baseId: client.baseId, tableId, viewId } })
    : navigate({ to: "/base/$baseId/$tableId", params: { baseId: client.baseId, tableId } }), [client.baseId, navigate]);

  const goDash = (dashId: string) => navigate({ to: "/base/$baseId/dash/$dashId", params: { baseId: client.baseId, dashId } });

  const addDashboard = () =>
    client
      .schemaOp({ op: "createDashboard", name: "Dashboard" })
      .then(r => { if (r.id) return goDash(r.id); })
      .catch(toastError);

  const dashMenu = (anchor: HTMLElement, d: Dashboard) =>
    setMenu({
      anchor,
      items: [
        {
          label: "Rename dashboard",
          icon: "edit",
          disabled: !client.canEditSchema,
          onClick: () => {
            const name = window.prompt("Dashboard name", d.name);
            if (name?.trim()) client.schemaOp({ op: "updateDashboard", dashboardId: d.id, name }).catch(toastError);
          },
        },
        "sep",
        {
          label: "Delete dashboard",
          icon: "trash",
          danger: true,
          disabled: !client.canEditSchema,
          onClick: () => {
            if (!window.confirm(`Delete the dashboard "${d.name}"? Records are not deleted.`)) return;
            client.schemaOp({ op: "deleteDashboard", dashboardId: d.id }).then(() => go(schema.tables[0].id)).catch(toastError);
          },
        },
      ],
    });

  const addTable = async () => {
    try {
      const res = await client.schemaOp({ op: "createTable", name: "Table" });
      if (res.id) go(res.id);
    } catch (e) {
      toastError(e);
    }
  };

  const addView = async (type: ViewType) => {
    if (!table) return;
    const names: Record<ViewType, string> = { grid: "Grid view", kanban: "Kanban", form: "Form", calendar: "Calendar", timeline: "Timeline", gallery: "Gallery" };
    try {
      const res = await client.schemaOp({ op: "createView", tableId: table.id, view: { name: names[type], type } });
      if (res.id) go(table.id, res.id);
      // On narrow screens the sidebar covers the view; close it so the new view is visible.
      if (window.innerWidth <= 900) setSidebar(false);
    } catch (e) {
      toastError(e);
    }
  };

  const tableMenu = (anchor: HTMLElement, tId: string) => {
    const t = schema.tables.find(x => x.id === tId)!;
    setMenu({
      anchor,
      items: [
        {
          label: "Rename table",
          icon: "edit",
          disabled: !client.canEditSchema,
          onClick: () => {
            const name = window.prompt("Table name", t.name);
            if (name?.trim()) client.schemaOp({ op: "updateTable", tableId: t.id, name }).catch(toastError);
          },
        },
        { label: "Export CSV", icon: "download", onClick: () => (window.location.href = `/api/bases/${client.baseId}/export.csv?tableId=${t.id}&name=${encodeURIComponent(t.name)}`) },
        "sep",
        {
          label: "Delete table",
          icon: "trash",
          danger: true,
          disabled: !client.canEditSchema || schema.tables.length <= 1,
          onClick: () => {
            if (!window.confirm(`Delete the table "${t.name}" and all of its records? This cannot be undone.`)) return;
            client.schemaOp({ op: "deleteTable", tableId: t.id }).then(() => go(schema.tables.find(x => x.id !== t.id)!.id)).catch(toastError);
          },
        },
      ],
    });
  };

  const viewMenu = (anchor: HTMLElement, v: View) =>
    setMenu({
      anchor,
      items: [
        {
          label: starred.has(v.id) ? "Remove from favorites" : "Add to favorites",
          onClick: () => {
            if (!starred.delete(v.id)) starred.add(v.id);
            saveFavorites([...starred].join(","));
          },
        },
        {
          label: "Rename view",
          icon: "edit",
          disabled: !client.canEditSchema,
          onClick: () => {
            const name = window.prompt("View name", v.name);
            if (name?.trim()) client.schemaOp({ op: "updateView", viewId: v.id, patch: { name } }).catch(toastError);
          },
        },
        {
          label: "Duplicate view",
          icon: "copy",
          disabled: !client.canEditSchema,
          onClick: () => client.schemaOp({ op: "createView", tableId: v.tableId, view: { name: v.name + " copy", type: v.type, config: v.config } }).then(r => { if (r.id) return go(v.tableId, r.id); }).catch(toastError),
        },
        "sep",
        {
          label: "Delete view",
          icon: "trash",
          danger: true,
          disabled: !client.canEditSchema || views.length <= 1,
          onClick: () => {
            if (!window.confirm(`Delete the view "${v.name}"? Records are not deleted.`)) return;
            client.schemaOp({ op: "deleteView", viewId: v.id }).then(() => go(v.tableId)).catch(toastError);
          },
        },
      ],
    });

  const jobs = schema.jobs ?? [];
  const stale = new Set(jobs.flatMap(j => j.staleFields ?? []));
  const staleNames = schema.fields.filter(f => stale.has(f.id)).map(f => f.name);

  return (
    <div className="base-page" style={{ ["--base-color" as string]: client.info.base.color }}>
      <header className="base-header">
        <Link to="/" search={{ ws: client.info.base.workspace_id }} className="icon-btn home-btn" aria-label="Workspace bases"><Logo size={20} /></Link>
        <span className="base-tile" aria-hidden="true">{initials(baseName)}</span>
        <input
          className="base-name"
          value={baseName}
          disabled={!client.canEditSchema}
          onChange={e => setBaseName(e.target.value)}
          onBlur={() => {
            if (baseName.trim() && baseName !== client.info.base.name) {
              patch(`/api/bases/${client.baseId}`, { name: baseName.trim() }).then(() => client.rename(baseName.trim())).catch(toastError);
            }
          }}
          onKeyDown={e => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          aria-label="Base name"
        />
        {!client.writable && <span className="badge">Read only</span>}
        <div className="grow" />
        {client.canEditSchema && (
          <nav className="base-sections" aria-label="Base sections">
            <Link to="/base/$baseId" params={{ baseId: client.baseId }} activeOptions={{ exact: true }} className={"base-section" + (!automations ? " active" : "")} aria-current={!automations ? "page" : undefined}>Data</Link>
            <Link to="/base/$baseId/automations" params={{ baseId: client.baseId }} className={"base-section auto-link" + (automations ? " active" : "")} aria-current={automations ? "page" : undefined}>
              Automations
              {autoAlert && <span className="alert-dot" title="An automation was switched off after repeated failures" />}
            </Link>
          </nav>
        )}
        <div className="grow" />
        {jobs.length > 0 && (
          <span className="job-pill" role="status" title={[...jobs.map(j => j.label), ...staleNames].join(", ")}>
            {!jobs[0].error && <Spinner size={12} />}
            {staleNames.length > 0 && `Stale values in ${staleNames.length} ${staleNames.length === 1 ? "field" : "fields"}. `}
            {jobs[0].error ?? jobs[0].label}{jobs[0].total > 0 ? ` ${Math.min(100, Math.floor((jobs[0].done / jobs[0].total) * 100))}%` : ""}
            {jobs[0].error && jobs[0].retryAt === null && client.canEditSchema && (
              <button className="link-btn" onClick={() => post(`/api/bases/${client.baseId}/jobs/${jobs[0].id}/retry`).catch(toastError)}>Retry</button>
            )}
          </span>
        )}
        <LiveStatus client={client} />
        <HistoryButtons client={client} />
        <NotificationBell />
        <Link to="/workspace/$workspaceId/settings/$tab" params={{ workspaceId: client.info.base.workspace_id, tab: "members" }} className="btn btn-sm btn-share">Share</Link>
      </header>

      <nav className="table-tabs" aria-label="Tables">
        {!dash && !automations && <button ref={sidebarToggleRef} className="icon-btn sidebar-toggle" onClick={toggleSidebar} aria-label="Toggle views" aria-expanded={sidebar} aria-controls={table ? "view-sidebar" : undefined}><Icon name="menu" /></button>}
        {schema.tables.map(t => (
          <div key={t.id} className={"table-tab" + (!dash && !automations && t.id === table?.id ? " active" : "")}>
            <button aria-current={!dash && !automations && t.id === table?.id ? "page" : undefined} onClick={() => go(t.id)} onContextMenu={e => { e.preventDefault(); tableMenu(e.currentTarget, t.id); }}>{t.name}</button>
            {!dash && !automations && t.id === table?.id && (
              <button className="tab-menu" onClick={e => tableMenu(e.currentTarget, t.id)} aria-label="Table options"><Icon name="chevron" size={12} /></button>
            )}
          </div>
        ))}
        {client.dashboards().map(d => (
          <div key={d.id} className={"table-tab dash-tab" + (d.id === dash?.id ? " active" : "")}>
            <button aria-current={d.id === dash?.id ? "page" : undefined} onClick={() => goDash(d.id)} onContextMenu={e => { e.preventDefault(); dashMenu(e.currentTarget, d); }}><Icon name="chart" size={13} /> {d.name}</button>
            {d.id === dash?.id && (
              <button className="tab-menu" onClick={e => dashMenu(e.currentTarget, d)} aria-label="Dashboard options"><Icon name="chevron" size={12} /></button>
            )}
          </div>
        ))}
        {client.canEditSchema && (
          <button
            className="table-add"
            aria-label="Add or import"
            title="Add or import"
            onClick={e =>
              setMenu({
                anchor: e.currentTarget,
                items: [
                  { label: "New dashboard", icon: "chart", onClick: addDashboard },
                  { label: "Blank table", icon: "table", onClick: addTable },
                  { label: "Import CSV", icon: "upload", onClick: () => setDialog("csv") },
                  { label: "Import from Airtable", icon: "import", onClick: () => setDialog("airtable") },
                ],
              })
            }
          >
            <Icon name="plus" size={15} />
          </button>
        )}
      </nav>

      {automations ? (
        <div className="base-body">
          <main className="view-main">
            <Suspense fallback={<div className="center-page"><Spinner /></div>}>
              {client.canEditSchema ? <AutomationsPage client={client} automationId={automationId} /> : <p>Creator access is required to manage automations.</p>}
            </Suspense>
          </main>
        </div>
      ) : dash ? (
        <div className="base-body">
          <main className="view-main">
            <Suspense fallback={<div className="center-page"><Spinner /></div>}>
              <DashboardPage key={dash.id} client={client} dashboard={dash} onExpand={(tableId, id) => setDashRecord({ tableId, id })} />
            </Suspense>
          </main>
        </div>
      ) : (
        <div className="base-body" data-sidebar-open={sidebar}>
          {table && <div className="view-sidebar-backdrop" data-open={sidebar} onClick={() => setSidebar(false)} aria-hidden="true" />}
          {table && (
            <>
            <div className="view-sidebar-slot" data-open={sidebar} aria-hidden="true" />
            <aside ref={sidebarRef} id="view-sidebar" className="view-sidebar" aria-label="Views" onKeyDown={e => { if (e.key === "Escape" && !menu) {
                e.preventDefault();
                if (viewQuery) { setViewQuery(""); viewSearch.current?.focus(); }
                else { setSidebar(false); sidebarToggleRef.current?.focus(); }
              } }} aria-hidden={!sidebar} {...(!sidebar ? { inert: "" } : {})}>
              {client.canEditSchema && (
                <button className="view-create view-create-main" onClick={e => setMenu({
                  anchor: e.currentTarget,
                  items: (["grid", "kanban", "calendar", "timeline", "gallery", "form"] as ViewType[]).map(t => ({ label: VIEW_LABELS[t], icon: VIEW_ICONS[t], onClick: () => addView(t) })),
                })}>
                  <Icon name="plus" size={15} /> Create new…
                </button>
              )}
              <input ref={viewSearch} className="input view-search" type="search" aria-label="Find a view" placeholder="Find a view" value={viewQuery} onChange={e => setViewQuery(e.target.value)} />
              {!orderedViews.length && viewQuery && <div className="view-search-empty">
                <span role="status">No matching views</span>
                <button className="btn btn-sm" onClick={() => { setViewQuery(""); viewSearch.current?.focus(); }}>Clear search</button>
              </div>}
              {orderedViews.map(v => (
                <div key={v.id} className={"view-item" + (v.id === view?.id ? " active" : "")}>
                  <button className="view-link" aria-current={view?.id === v.id ? "page" : undefined} onClick={() => { setViewQuery(""); go(v.tableId, v.id); if (window.innerWidth <= 900) setSidebar(false); }}>
                    <span className={`view-icon view-icon-${v.type}`}><Icon name={VIEW_ICONS[v.type]} size={15} /></span> <span>{v.name}</span>{starred.has(v.id) && <span role="img" aria-label="Favorite">★</span>}
                  </button>
                  <button className="icon-btn view-menu" onClick={e => viewMenu(e.currentTarget, v)} aria-label={`Options for ${v.name}`}><Icon name="dots" size={14} /></button>
                </div>
              ))}
            </aside>
            </>
          )}

          <main ref={viewMainRef} className="view-main" {...(sidebar && narrow ? { inert: "" } : {})}>
            {view && table ? (
              <>
                {view.type !== "form" && <ViewToolbar key={view.id}
                  client={client}
                  view={view}
                  search={search}
                  setSearch={setSearch}
                  gridToolsRef={setGridTools}
                  onAddRecord={async () => {
                    const created = await client.createRows(table.id, [{}]);
                    if (created[0]) setExpanded(created[0].id);
                  }}
                />}
                <div className="view-content">
                  <Suspense fallback={<div className="center-page"><Spinner /></div>}>
                    {view.type === "grid" && <GridView key={view.id} toolbar={gridTools} client={client} view={view} search={search} handlers={handlers} />}
                    {view.type === "kanban" && <KanbanView key={view.id} client={client} view={view} search={search} onExpand={setExpanded} />}
                    {view.type === "gallery" && <GalleryView key={view.id} client={client} view={view} search={search} onExpand={setExpanded} />}
                    {view.type === "calendar" && <CalendarView key={view.id} client={client} view={view} search={search} onExpand={setExpanded} />}
                    {view.type === "timeline" && <TimelineView key={view.id} client={client} view={view} search={search} onExpand={setExpanded} />}
                    {view.type === "form" && <FormView key={view.id} client={client} view={view} />}
                  </Suspense>
                </div>
              </>
            ) : (
              <div className="center-page"><Spinner /></div>
            )}
          </main>
        </div>
      )}

      <DialogPresence>{expanded !== null && view && <RecordModal client={client} view={view} rowId={expanded} onClose={() => setExpanded(null)} onNavigate={setExpanded} onOpenRecord={(tableId, id) => setDashRecord({ tableId, id })} />}</DialogPresence>
      {/* Records opened from another record or a dashboard stack on top. */}
      <DialogPresence>{dashRecord && client.viewsOf(dashRecord.tableId)[0] && (
        <RecordModal client={client} view={client.viewsOf(dashRecord.tableId)[0]} rowId={dashRecord.id} onClose={() => setDashRecord(null)} onNavigate={id => setDashRecord({ ...dashRecord, id })} onOpenRecord={(tableId, id) => setDashRecord({ tableId, id })} />
      )}</DialogPresence>
      <DialogPresence>{fieldDialog && table && (
        <FieldDialog
          client={client}
          tableId={table.id}
          viewId={view?.id}
          anchor={fieldDialog.anchor}
          field={fieldDialog.fieldId ? client.field(fieldDialog.fieldId) : undefined}
          position={fieldDialog.position}
          onClose={() => setFieldDialog(null)}
        />
      )}</DialogPresence>
      {menu && <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} />}
      <DialogPresence>{client.canEditSchema && dialog === "csv" && <ImportCsv client={client} onClose={() => setDialog(null)} />}</DialogPresence>
      <DialogPresence>{client.canEditSchema && dialog === "airtable" && <ImportAirtable client={client} onClose={() => { setDialog(null); void navigate({ to: ".", search: prev => ({ ...prev, import: undefined }), replace: true }); }} />}</DialogPresence>
      <ToastOnJobs client={client} />
    </div>
  );
}

/** Tells the user when background work (imports, recomputes) finishes. */
function LiveStatus({ client }: { client: BaseClient }) {
  useChannel(client.sync.connection);
  useChannel(client.sync.cursors);
  useEffect(() => client.trackRender("presence"));
  const others = client.presence.filter(p => p.userId !== client.info.me.id).reduce<typeof client.presence>((acc, p) => (acc.some(x => x.userId === p.userId) ? acc : [...acc, p]), []);
  return <>
    <span className={"conn-dot" + (client.connected ? " on" : "")} title={client.connected ? "Live" : "Reconnecting"} />
    <div className="presence">
      {others.slice(0, 5).map(p => <Avatar key={p.sid} name={p.name} color={p.color} size={26} />)}
    </div>
  </>;
}

function HistoryButtons({ client }: { client: BaseClient }) {
  useChannel(client.history);
  useChannel(client.pending);
  return <>
    {client.pending.size > 0 && <span role="status">Saving...</span>}
    <button className="icon-btn" disabled={!client.history.canUndo} onClick={() => client.undo()} title="Undo (Ctrl+Z)" aria-label="Undo"><Icon name="undo" /></button>
    <button className="icon-btn" disabled={!client.history.canRedo} onClick={() => client.redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo"><Icon name="redo" /></button>
  </>;
}

function ToastOnJobs({ client }: { client: BaseClient }) {
  useBase(client);
  const count = client.schema.jobs?.length ?? 0;
  const [prev, setPrev] = useState(count);
  useEffect(() => {
    if (prev > 0 && count === 0) toast("Background update finished");
    setPrev(count);
  }, [count, prev]);
  return null;
}
