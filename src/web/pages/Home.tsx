import { lazy, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useAppearance, usePreference } from "../preferences";
import { Menu } from "@base-ui/react/menu";
import { ApiError, del, get, getConfig, patch, post, type AppConfig, type Me, type WorkspaceInfo } from "../api";
import type { BaseRow } from "../../shared/workspaces";
import { can } from "../../shared/permissions";
import { Reader } from "./Reader";
import { PolicyEditor } from "./PolicyEditor";
import { BasePrivacy } from "./BasePrivacy";
import { Link, useNavigate } from "@tanstack/react-router";
import { productName } from "../../shared/product";
import { Avatar, Button, confirmDialog, DialogPresence, Icon, initials, Logo, Modal, Spinner } from "../ui";
import { toastError } from "../toast";
import { fmtUsage, limitOf, setLimitContext, upgradeTarget } from "../limits";
import "./pages.css";
import styles from "./Home.module.css";
import { NotificationBell } from "../NotificationBell";
import { PasskeyPrompt } from "./Passkeys";

const WorkspaceSettings = lazy(() => import("./Settings").then(m => ({ default: m.WorkspaceSettings })));

const WS_KEY = "rowflare:workspace";

function readStored(): string | null {
  try {
    return localStorage.getItem(WS_KEY);
  } catch {
    return null;
  }
}

function store(id: string) {
  try {
    localStorage.setItem(WS_KEY, id);
  } catch {
    // Storage may be unavailable (private mode); the choice is simply not remembered.
  }
}

export default function Home({ workspaceId, settingsTab }: { workspaceId?: string; settingsTab?: string }) {
  const navigate = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  useAppearance(me?.user?.id);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const [configFailed, setConfigFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const [passkeyPromptDone, setPasskeyPromptDone] = useState(false);
  const retry = () => {
    setMe(null);
    setAttempt(n => n + 1);
  };

  useEffect(() => {
    let live = true;
    setFailure(null);
    setConfigFailed(false);
    get<Me>("/api/auth/me").then(account => {
      if (!live) return;
      if (!account.user) void navigate({ to: "/login", search: { next: location.pathname + location.search }, replace: true });
      else setMe(account);
    }).catch(error => { if (live) setFailure(error); });
    getConfig().then(value => { if (live) setConfig(value); }).catch(() => { if (live) setConfigFailed(true); });
    return () => { live = false; };
  }, [attempt, navigate]);

  const [storedId, setStoredId] = useState(readStored);
  const selected = workspaceId ?? storedId;
  const ws = me?.workspaces.find(w => w.id === selected) ?? (workspaceId ? undefined : me?.workspaces[0]);
  useEffect(() => {
    if (!ws) return;
    store(ws.id);
    setStoredId(ws.id);
    setLimitContext(ws.id, ws.role);
  }, [ws]);

  if (failure) return <main className={`${styles.page} center-page`}><LoadError error={failure} title="Could not load your workspaces" retry={retry} /></main>;
  if (!me?.user) return <main className={`${styles.page} center-page`}><Spinner size={24} /></main>;
  const user = me.user;
  const selectWs = (id: string) => navigate({ to: "/", search: { ws: id } });

  const logout = async () => {
    try {
      await post("/api/auth/logout");
    } catch {
      // Ignore; the session cookie is cleared server side when possible.
    }
    navigate({ to: "/login" });
  };

  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <Link to="/" className={styles.brand} aria-label={`${productName} home`}><Logo size={24} /><span>{productName}</span></Link>
        {me.workspaces.length > 0 && <Menu.Root>
          <Menu.Trigger className={styles.switcher} aria-label={`Switch workspace: ${ws?.name ?? "Choose workspace"}`}>
            <span>{ws?.name ?? "Choose workspace"}</span><Icon name="chevron" size={14} />
          </Menu.Trigger>
          <Popup align="start">
            {me.workspaces.map(w => <Menu.Item key={w.id} aria-current={w.id === ws?.id} onClick={() => selectWs(w.id)}>
              <Icon name={w.id === ws?.id ? "check" : "table"} />{w.name}
            </Menu.Item>)}
            <Menu.Separator />
            <Menu.Item onClick={() => setCreating(true)}><Icon name="plus" />New workspace</Menu.Item>
          </Popup>
        </Menu.Root>}
        <NotificationBell className={styles.bell} />
        <Menu.Root>
          <Menu.Trigger className={styles.account} aria-label="Account menu"><Avatar name={user.name} size={32} title={user.email || user.name} /></Menu.Trigger>
          <Popup>
            <Menu.Item onClick={() => navigate({ to: "/settings/$tab", params: { tab: "account" } })}><Icon name="settings" />Account settings</Menu.Item>
            {user.instanceAdmin && <Menu.Item onClick={() => navigate({ to: "/settings/$tab", params: { tab: "directory" } })}><Icon name="user2" />Instance directory</Menu.Item>}
            <Menu.Item onClick={logout}><Icon name="logout" />Log out</Menu.Item>
          </Popup>
        </Menu.Root>
      </header>
      <div className={styles.shell}>
      {me.workspaces.length > 0 && <nav className={styles.side} aria-label="Workspaces">
        <div className={styles.sideTitle}>Workspaces</div>
        <ul>
          {me.workspaces.map(w => <li key={w.id}>
            <Link to="/" search={{ ws: w.id }} className={styles.sideLink} aria-current={w.id === ws?.id ? "page" : undefined}>
              <span className={styles.sideTile} aria-hidden="true">{initials(w.name)}</span><span className={styles.sideName}>{w.name}</span>
            </Link>
          </li>)}
        </ul>
        <div className={styles.sideFoot}>
          <Link to="/settings/$tab" params={{ tab: "account" }} className={styles.sideLink}><Icon name="settings" />Account settings</Link>
          <Button icon="plus" className={styles.sideCreate} onClick={() => setCreating(true)}>New workspace</Button>
        </div>
      </nav>}
      <main className={styles.main}>
        <DialogPresence>{user.passkeyPrompt && !passkeyPromptDone && <PasskeyPrompt email={user.email} onClose={() => setPasskeyPromptDone(true)} />}</DialogPresence>
        {config?.accountMail && user.emailVerified === false && <VerifyBanner email={user.email} />}
        {configFailed && <div className="banner" role="alert">Could not load workspace options. <Button onClick={retry}>Retry</Button></div>}
        {ws && settingsTab && <WorkspaceSettings key={ws.id} ws={ws} tab={settingsTab} meId={user.id}
          billing={config?.billing} onChanged={async () => setMe(await get<Me>("/api/auth/me"))} />}
        {ws && !settingsTab && <Directory accountId={user.id} key={`${user.id}:${ws.id}:${ws.role}`} ws={ws} config={config} retry={retry} />}
        {!ws && (
          <section className={styles.empty}>
            <Icon name="table" size={32} />
            <h1>{workspaceId ? "Workspace unavailable" : "No workspace access"}</h1>
            <p>{workspaceId ? "This workspace no longer exists or you don't have access to it." : "Ask a workspace owner for an invitation or contact your administrator."}</p>
            <div className={styles.actions}>
              {me.workspaces[0] ? <Button onClick={() => selectWs(me.workspaces[0]!.id)}>Open {me.workspaces[0].name}</Button>
                : <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>Create workspace</Button>}
              <Link to="/settings/$tab" params={{ tab: "account" }}>Account settings</Link>
            </div>
          </section>
        )}
      </main>
      </div>
      <DialogPresence>{creating && (
        <NameModal
          title="New workspace"
          label="Workspace name"
          initial=""
          submitText="Create workspace"
          onClose={() => setCreating(false)}
          onSubmit={async name => {
            const r = await post<{ id: string }>("/api/workspaces", { name });
            retry();
            await selectWs(r.id);
          }}
        />
      )}</DialogPresence>
    </div>
  );
}

function Popup({ children, align = "end" }: { children: React.ReactNode; align?: "start" | "end" }) {
  return <Menu.Portal><Menu.Positioner align={align} sideOffset={6} className={styles.positioner}>
    <Menu.Popup className={styles.popup}>{children}</Menu.Popup>
  </Menu.Positioner></Menu.Portal>;
}

function LoadError({ error, title, retry }: { error: Error; title: string; retry: () => void }) {
  const unavailable = error instanceof ApiError && [403, 404].includes(error.status);
  return <section role="alert" className={styles.empty}>
    <h2>{unavailable ? "Workspace unavailable" : title}</h2>
    <p>{unavailable ? "You may no longer have access. Switch workspaces or refresh your membership." : error.message}</p>
    {error instanceof ApiError && error.requestId && <small>Request ID: {error.requestId}</small>}
    <Button onClick={retry}>Try again</Button>
  </section>;
}

function Directory({ accountId, ws, config, retry }: { accountId: string; ws: WorkspaceInfo; config: AppConfig | null; retry: () => void }) {
  const [favorites, saveFavorites] = usePreference(`${accountId}:${ws.id}:starredBases`, "");
  const starred = new Set(favorites.split(",").filter(Boolean));
  const movedStar = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!movedStar.current) return;
    document.getElementById(`star-base-${movedStar.current}`)?.focus();
    movedStar.current = null;
  }, [favorites]);
  const toggleStar = (id: string) => {
    movedStar.current = id;
    if (!starred.delete(id)) starred.add(id);
    saveFavorites([...starred].join(","));
  };
  const [bases, setBases] = useState<BaseRow[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [query, setQuery] = useState("");
  const [layout, setLayout] = usePreference(`${accountId}:homeLayout`, "grid");
  const [modal, setModal] = useState<null | { newBase: string } | { rename: BaseRow } | { reader: BaseRow } | { policy: BaseRow } | { access: BaseRow }>(null);
  useEffect(() => {
    let live = true;
    get<BaseRow[]>(`/api/workspaces/${ws.id}/bases`).then(rows => {
      if (live) setBases(rows);
    }).catch(err => { if (live) setError(err); });
    return () => { live = false; };
  }, [ws.id]);

  const removeBase = async (base: BaseRow) => {
    if (!confirmDialog(`Delete "${base.name}"? All tables, records and attachments in it are deleted permanently.`)) return;
    try {
      await del(`/api/bases/${base.id}`);
      setBases(list => list?.filter(x => x.id !== base.id) ?? null);
    } catch (e) { toastError(e); }
  };
  if (error) return <LoadError error={error} title="Could not load bases" retry={retry} />;
  const canEdit = can(ws.role, "createBase");
  const term = query.trim().toLowerCase();
  const matches = bases?.filter(base => base.name.toLowerCase().includes(term)) ?? [];
  const favoritesList = matches.filter(base => starred.has(base.id));
  const otherBases = matches.filter(base => !starred.has(base.id));
  const renderList = (rows: BaseRow[], title: string) => rows.length > 0 && <>
    {favoritesList.length > 0 && <h3 className={styles.sectionTitle}>{title}</h3>}
    <ul className={styles.list} data-layout={layout === "list" ? "list" : "grid"} aria-label={title}>
      {rows.map(base => <BaseCard key={base.id} base={base} starred={starred.has(base.id)} onStar={() => toggleStar(base.id)}
        onRead={() => setModal({ reader: base })} onPolicy={() => setModal({ policy: base })} canEdit={canEdit} isOwner={ws.role === "owner"}
        onAccess={() => setModal({ access: base })} onRename={() => setModal({ rename: base })} onDelete={() => removeBase(base)} />)}
    </ul>
  </>;
  return (
    <div className={styles.directory}>
      {bases && <UsageNotice key={bases.length} ws={ws} billing={!!config?.billing} />}
      <div className={styles.heading}>
        <h1>{ws.name}</h1><span className="role-chip">{ws.role}</span>
        <Link to="/workspace/$workspaceId/settings/$tab" params={{ workspaceId: ws.id, tab: "members" }} className="btn btn-sm">
          <Icon name="settings" size={15} />Workspace settings
        </Link>
      </div>
      <div className={styles.toolbar}>
        <h2>Bases {bases && <span>{bases.length}</span>}</h2>
        {!!bases?.length && <label className={styles.search}>
          <Icon name="search" /><input type="search" aria-label="Search bases" placeholder="Search bases" value={query} onChange={e => setQuery(e.target.value)} />
        </label>}
        {!!bases?.length && <div className={styles.layoutToggle} role="group" aria-label="Layout">
          <button type="button" aria-pressed={layout === "list"} aria-label="List" title="List" onClick={() => setLayout("list")}><Icon name="menu" /></button>
          <button type="button" aria-pressed={layout !== "list"} aria-label="Grid" title="Grid" onClick={() => setLayout("grid")}><Icon name="gallery" /></button>
        </div>}
        {canEdit && bases && config && <Button variant="primary" icon="plus" onClick={() => setModal({ newBase: "blank" })}>New base</Button>}
      </div>
      {!bases ? <div className={styles.empty} role="status"><Spinner size={22} />Loading bases</div>
        : !bases.length ? <section className={styles.empty}>
          <Icon name="grid" size={32} /><h2>No bases yet</h2>
          <p>{canEdit ? "Start with a blank base, a template or your Airtable data." : "Bases will appear here when an editor creates one."}</p>
          {canEdit && config && <div className={styles.actions}>
            {config.templates[0] && <Button icon="grid" onClick={() => setModal({ newBase: config.templates[0]!.slug })}>Use a template</Button>}
            <Button icon="import" onClick={() => setModal({ newBase: "airtable" })}>Import from Airtable</Button>
          </div>}
        </section> : !matches.length ? <section className={styles.empty}>
          <h2 role="status">No matching bases</h2><Button onClick={() => setQuery("")}>Clear search</Button>
        </section> : <>
          {renderList(favoritesList, "Starred bases")}
          {renderList(otherBases, favoritesList.length ? "Other bases" : "Bases")}
        </>}
      <DialogPresence>{modal && "newBase" in modal && config && <NewBaseModal ws={ws} config={config} initialChoice={modal.newBase} onClose={() => setModal(null)} />}</DialogPresence>
      <DialogPresence>{modal && "reader" in modal && <Reader base={modal.reader} close={() => setModal(null)} />}</DialogPresence>
      <DialogPresence>{modal && "policy" in modal && <PolicyEditor base={modal.policy} close={() => setModal(null)} saved={retry} />}</DialogPresence>
      <DialogPresence>{modal && "access" in modal && <BasePrivacy base={modal.access} close={() => setModal(null)} saved={restricted =>
        setBases(list => list?.map(b => b.id === modal.access.id ? { ...b, restricted } : b) ?? null)} />}</DialogPresence>
      <DialogPresence>{modal && "rename" in modal && (
        <NameModal
          title="Rename base"
          label="Base name"
          initial={modal.rename.name}
          submitText="Save"
          onClose={() => setModal(null)}
          onSubmit={async name => {
            await patch(`/api/bases/${modal.rename.id}`, { name });
            setBases(list => list?.map(x => (x.id === modal.rename.id ? { ...x, name } : x)) ?? null);
          }}
        />
      )}</DialogPresence>
    </div>
  );
}

function BaseCard({ base, starred, onStar, canEdit, isOwner, onRead, onPolicy, onAccess, onRename, onDelete }: { base: BaseRow; starred: boolean; onStar: () => void; onRead: () => void; onPolicy: () => void; canEdit: boolean; isOwner: boolean; onAccess: () => void; onRename: () => void; onDelete: () => void }) {
  return (
    <li className={styles.card}>
      {base.reader ? <button className={styles.open} onClick={onRead}>
        <span className={styles.tile} style={{ backgroundColor: base.color }} aria-hidden="true">{initials(base.name)}</span>
        <span className="grow"><strong>{base.name}</strong><small>Limited reader</small></span>
      </button> : <Link className={styles.open} to="/base/$baseId" params={{ baseId: base.id }}>
        <span className={styles.tile} style={{ backgroundColor: base.color }} aria-hidden="true">{initials(base.name)}</span>
        <span className="grow"><strong title={base.name}>{base.name}</strong>
          <small>{base.restricted && "Restricted · "}Created {new Date(base.created_at).toLocaleDateString()}</small>
        </span>
      </Link>}
      <button id={`star-base-${base.id}`} className={styles.options} aria-label={`Star ${base.name}`} aria-pressed={starred} title={starred ? "Remove from starred bases" : "Star base"} onClick={onStar}>
        <Icon name="star" size={18} />
      </button>
      {canEdit && !base.reader && <Menu.Root>
        <Menu.Trigger className={styles.options} aria-label={`Options for ${base.name}`}><Icon name="dots" size={20} /></Menu.Trigger>
        <Popup>
          {isOwner && <Menu.Item onClick={onAccess}><Icon name="user2" />Base access</Menu.Item>}
          {isOwner && <Menu.Item onClick={onPolicy}><Icon name="shield" />Data policy</Menu.Item>}
          <Menu.Item onClick={onRename}><Icon name="edit" />Rename</Menu.Item>
          {isOwner && <Menu.Separator />}
          {isOwner && <Menu.Item className={styles.danger} onClick={onDelete}><Icon name="trash" />Delete base</Menu.Item>}
        </Popup>
      </Menu.Root>}
    </li>
  );
}

function NameModal({ title, label, initial, submitText, onClose, onSubmit }: { title: string; label: string; initial: string; submitText: string; onClose: () => void; onSubmit: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} width={420}>
      <form className="stack" onSubmit={submit}>
        <div>
          <label className="field-label" htmlFor="name-modal-input">{label}</label>
          <input id="name-modal-input" className="input" value={name} onChange={e => setName(e.target.value)} autoFocus required onFocus={e => e.target.select()} />
        </div>
        {error && <div className="page-err" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
            {busy && <Spinner size={14} />} {submitText}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function NewBaseModal({ ws, config, initialChoice, onClose }: { ws: WorkspaceInfo; config: AppConfig; initialChoice: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [choice, setChoice] = useState(initialChoice);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const template = config.templates.find(t => t.slug === choice);
  const placeholder = choice === "airtable" ? "Airtable import" : template?.name ?? "Untitled base";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = choice === "airtable" ? { name: name.trim() || "Airtable import" } : { name: name.trim() || placeholder, template: template?.slug };
      const r = await post<{ id: string }>(`/api/workspaces/${ws.id}/bases`, body);
      navigate({ to: "/base/$baseId", params: { baseId: r.id }, search: { import: choice === "airtable" ? "airtable" : undefined } });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  const options = [
    { id: "blank", icon: "plus", title: "Start from scratch", desc: "An empty base with one table." },
    ...config.templates.map(t => ({ id: t.slug, icon: "grid", title: t.name, desc: t.description })),
    { id: "airtable", icon: "import", title: "Import from Airtable", desc: "Copy tables, fields and records with a personal access token." },
  ];
  return (
    <Modal title="Create a base" onClose={onClose} width={520}>
      <form className="stack" onSubmit={submit}>
        <div className="choice-list" role="group" aria-label="How to start">
          {options.map(o => (
            <button key={o.id} type="button" className="choice" aria-pressed={choice === o.id} onClick={() => setChoice(o.id)}>
              <span className="choice-icon"><Icon name={o.icon} /></span>
              <span className="grow">
                <span className="choice-title">{o.title}</span>
                <span className="choice-desc">{o.desc}</span>
              </span>
            </button>
          ))}
        </div>
        <div>
          <label className="field-label" htmlFor="new-base-name">Base name</label>
          <input id="new-base-name" className="input" value={name} placeholder={placeholder} onChange={e => setName(e.target.value)} />
        </div>
        {error !== null && <ErrorWithUpgrade error={error} owner={ws.role === "owner"} />}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <Spinner size={14} />} {choice === "airtable" ? "Continue to import" : "Create base"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const VERIFY_HIDDEN = "rf-verify-hidden";

/** Until the email is confirmed: a reminder with "Send again"; hiding it lasts for this browser session. */
function VerifyBanner({ email }: { email: string }) {
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem(VERIFY_HIDDEN) === "1";
    } catch {
      return false;
    }
  });
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  if (hidden) return null;
  const resend = async () => {
    setState("busy");
    try {
      await post("/api/auth/verify/resend");
      setState("sent");
    } catch (e) {
      toastError(e);
      setState("idle");
    }
  };
  const hide = () => {
    try {
      sessionStorage.setItem(VERIFY_HIDDEN, "1");
    } catch {
      // Hidden for this page view only.
    }
    setHidden(true);
  };
  return (
    <div className="banner" role="status">
      <span className="grow">Check your inbox to confirm your email, <strong>{email}</strong>.</span>
      {state === "sent" ? <span className="muted">Sent. The new link works for 24 hours.</span> : <Button small onClick={resend} disabled={state === "busy"}>Send again</Button>}
      <Button small variant="ghost" icon="x" aria-label="Hide" onClick={hide} />
    </div>
  );
}

/** An error line; for a plan limit, owners get an Upgrade button and other members are told to ask an owner. */
function ErrorWithUpgrade({ error, owner }: { error: unknown; owner: boolean }) {
  const text = error instanceof Error ? error.message : String(error);
  const limit = limitOf(error);
  const upgrade = limit && owner ? upgradeTarget(limit) : null;
  return (
    <div className="page-err row" role="alert">
      <span className="grow">{text}{limit && !owner ? ". Ask a workspace owner to upgrade." : ""}</span>
      {upgrade && <Button small variant="primary" onClick={upgrade}>Upgrade</Button>}
    </div>
  );
}

interface UsageItem {
  key: string;
  label: string;
  used: number;
  limit: number | null;
}

/** At 80% of any plan limit: a notice, with a link to the Billing tab for owners. */
function UsageNotice({ ws, billing }: { ws: WorkspaceInfo; billing: boolean }) {
  const [near, setNear] = useState<UsageItem[]>([]);
  useEffect(() => {
    let live = true;
    get<{ usage: UsageItem[] }>(`/api/workspaces/${ws.id}/usage`)
      .then(r => live && setNear(r.usage.filter(u => u.limit && u.used >= u.limit * 0.8)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ws.id]);
  if (!near.length) return null;
  const full = near.some(u => u.used >= u.limit!);
  return (
    <div className={"banner" + (full ? " warn" : "")} role="status">
      <span className="grow">
        {near.map(u => `${u.label}: ${fmtUsage(u.key, u.used)} of ${fmtUsage(u.key, u.limit!)}`).join(" · ")}. {full ? "A plan limit is reached; adding more is blocked, existing data stays." : "This workspace is close to its plan's limits."}
        {ws.role !== "owner" && " Ask a workspace owner to upgrade."}
      </span>
      {ws.role === "owner" && billing && <Link to="/workspace/$workspaceId/settings/$tab" params={{ workspaceId: ws.id, tab: "billing" }} className="btn btn-sm btn-primary">See plans</Link>}
    </div>
  );
}
