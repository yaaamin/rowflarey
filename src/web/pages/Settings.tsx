import { Combobox } from "../Combobox";
import { useAppearance } from "../preferences";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, del, get, getConfig, patch, post, type Me, type WorkspaceInfo } from "../api";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { router, settingsRoute } from "../router";
import { productName } from "../../shared/product";
import { Avatar, Button, confirmDialog, copyText, Icon, Logo, Spinner } from "../ui";
import { toast, toastError } from "../toast";
import type { Member, Role } from "../../shared/types";
import { ErrorLine, Submit, useAction } from "./formParts";
import { AiSettings } from "../ai/AiSettings";
import { Billing } from "./Billing";
import { ConnectedAccounts } from "./ConnectedAccounts";
import { PasskeySettings } from "./Passkeys";
import { InstanceAuthentication } from "./InstanceAuthentication";
import { InstanceStorage } from "./InstanceStorage";
import { InstanceDirectory } from "./InstanceDirectory";
import { Sessions } from "./Sessions";
import { ServiceAccounts } from "./ServiceAccounts";
import { NotificationSettings } from "./NotificationSettings";
import { NotificationToasts } from "../NotificationBell";
import { can, roles, type TokenLevel } from "../../shared/permissions";
import type { BaseRow } from "../../shared/workspaces";
import "./pages.css";

const ACCOUNT_TABS = [
  { id: "account", label: "Account", icon: "user" },
  { id: "tokens", label: "API tokens", icon: "link" },
  { id: "instance", label: "Instance", icon: "settings" },
  { id: "directory", label: "Directory", icon: "user2" },
];

const WORKSPACE_TABS = [
  { id: "members", label: "Members", icon: "user2" },
  { id: "service-accounts", label: "Service accounts", icon: "link" },
  { id: "email", label: "Email sending", icon: "email" },
  { id: "ai", label: "AI services", icon: "sparkle" },
  { id: "billing", label: "Billing", icon: "chart" },
];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmtDate = (ts: number | null | undefined) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "-");

export default function Settings({ tab }: { tab: string }) {
  const { ws } = settingsRoute.useSearch();
  // Older bookmarks and hosted billing returns use /settings/$tab?ws=...
  if (WORKSPACE_TABS.some(t => t.id === tab)) {
    return ws ? <Navigate replace to="/workspace/$workspaceId/settings/$tab" params={{ workspaceId: ws, tab }} /> : <Navigate replace to="/" />;
  }
  return <AccountSettings tab={tab} />;
}

function AccountSettings({ tab }: { tab: string }) {
  const navigate = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const { choice, setChoice } = useAppearance(me?.user?.id);
  const [oidc, setOidc] = useState(false);
  const [passwords, setPasswords] = useState(true);
  const [passkeys, setPasskeys] = useState(false);
  const tabs = ACCOUNT_TABS.filter(t => !["instance", "directory"].includes(t.id) || me?.user?.instanceAdmin);
  const current = tabs.find(t => t.id === tab) ?? ACCOUNT_TABS[0]!;
  const active = current.id;

  const reload = () =>
    get<Me>("/api/auth/me").then(m => {
      if (!m.user) navigate({ to: "/login", search: { next: location.pathname + location.search }, replace: true });
      else setMe(m);
    });

  useEffect(() => {
    reload().catch(toastError);
    getConfig()
      .then(c => {
        setOidc(!!c.oidc);
        setPasswords(!c.oidc && c.emailAuth === "password");
        setPasskeys(!!c.passkeys);
      })
      .catch(toastError);
  }, []);

  if (!me?.user) return <div className="center-page"><Spinner size={24} /></div>;

  return (
    <div className="app-page">
      <NotificationToasts />
      <header className="topbar">
        <Link to="/" className="brand"><Logo size={24} /> <span className="brand-text">{productName}</span></Link>
        <span className="topbar-sep" />
        <Link to="/" className="btn btn-ghost btn-sm"><Icon name="back" size={14} /> Back to bases</Link>
      </header>
      <div className="settings-wrap">
        <nav className="settings-nav" aria-label="Account settings">
          {tabs.map(t => (
            <Link key={t.id} to="/settings/$tab" params={{ tab: t.id }} aria-current={active === t.id ? "page" : undefined}>
              <Icon name={t.icon} size={15} /> {t.label}
            </Link>
          ))}
        </nav>
        <main className="settings-main">
          <h1>{current.label}</h1>
          {active === "account" && <Account me={me} onSaved={reload} passwords={passwords} passkeys={passkeys} />}
          {active === "account" && <section className="card section">
            <h2>Appearance</h2>
            <label className="narrow">Theme on this device
              <Combobox value={choice} onValueChange={setChoice} options={[
                { value: "system", label: "Use system setting" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]} />
            </label>
          </section>}
          {active === "account" && <ConnectedAccounts email={me.user.email} />}
          {active === "account" && <NotificationSettings />}
          {active === "account" && <Sessions />}
          {active === "tokens" && <Tokens workspaces={me.workspaces} />}
          {active === "instance" && me.user.instanceAdmin && <><InstanceAccess /><InstanceAuthentication email={me.user.email} /><InstanceStorage email={me.user.email} /></>}
          {active === "directory" && me.user.instanceAdmin && <InstanceDirectory oidc={oidc} user={me.user} passwords={passwords} reload={reload} />}
        </main>
      </div>
    </div>
  );
}

export function WorkspaceSettings({ ws, tab, meId, billing, onChanged }: {
  ws: WorkspaceInfo; tab: string; meId: string; billing: boolean | undefined; onChanged: () => Promise<void>;
}) {
  const tabs = WORKSPACE_TABS.filter(t => {
    if (t.id === "service-accounts") return ws.role === "owner" && !ws.temporary;
    return t.id !== "billing" || billing;
  });
  const active = tabs.find(t => t.id === tab)?.id;
  return <div className="settings-main workspace-settings">
    <Link to="/" search={{ ws: ws.id }} className="btn btn-ghost btn-sm"><Icon name="back" size={14} /> Back to bases</Link>
    <h1>{ws.name} workspace settings</h1>
    <nav className="settings-nav" aria-label="Workspace settings">
      {tabs.map(t => <Link key={t.id} to="/workspace/$workspaceId/settings/$tab" params={{ workspaceId: ws.id, tab: t.id }} aria-current={active === t.id ? "page" : undefined}>
        <Icon name={t.icon} size={15} /> {t.label}
      </Link>)}
    </nav>
    {!active && !(tab === "billing" && billing === undefined) && <div className="page-note">This setting is unavailable.</div>}
    {active === "members" && <Members ws={ws} meId={meId} onChanged={onChanged} />}
    {active === "service-accounts" && <ServiceAccounts workspaceId={ws.id} />}
    {active === "email" && <MailSettings ws={ws} />}
    {active === "ai" && <AiSettings ws={ws} />}
    {active === "billing" && <Billing ws={ws} />}
  </div>;
}

type InstanceSettings = { signupPolicy: "invite_only" | "open" };
const INSTANCE_SETTINGS = "/api/admin/instance/settings";

function InstanceAccess() {
  const [saved, setSaved] = useState<InstanceSettings["signupPolicy"] | null>(null);
  const [policy, setPolicy] = useState<InstanceSettings["signupPolicy"]>("invite_only");
  const [loadError, setLoadError] = useState("");
  const action = useAction();
  useEffect(() => {
    let live = true;
    get<InstanceSettings>(INSTANCE_SETTINGS).then(r => {
      if (live) { setPolicy(r.signupPolicy); setSaved(r.signupPolicy); }
    }).catch(err => { if (live) setLoadError(message(err)); });
    return () => { live = false; };
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const r = await patch<InstanceSettings>(INSTANCE_SETTINGS, { signupPolicy: policy });
      setSaved(r.signupPolicy);
      toast("Signup policy updated");
    });
  };
  if (loadError) return <ErrorLine error={loadError} />;
  if (!saved) return <Spinner size={20} />;
  return (
    <form className="card section" onSubmit={submit}>
      <h2>Access</h2>
      <p className="section-desc">This setting applies to new accounts only. Existing accounts and workspace invites keep working.</p>
      <div className="narrow">
        <label className="field-label" htmlFor="signup-policy">Who can create an account?</label>
        <Combobox id="signup-policy" disabled={action.busy} value={policy}
          onValueChange={value => setPolicy(value === "open" ? "open" : "invite_only")} options={[
            { value: "invite_only", label: "Invited people only" },
            { value: "open", label: "Anyone with access to this instance" },
          ]} />
      </div>
      {policy === "open" && <p className="muted small">New users get their own workspace. They need an invite to join an existing one.</p>}
      <ErrorLine error={action.error} />
      <div><Submit busy={action.busy} disabled={policy === saved}>Save signup policy</Submit></div>
    </form>
  );
}

function Account({ me, onSaved, passwords, passkeys }: { me: Me; onSaved: () => Promise<void>; passwords: boolean; passkeys: boolean }) {
  const user = me.user!;
  const [name, setName] = useState(user.name);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const nameAction = useAction();
  const pwAction = useAction();
  const saveName = (e: FormEvent) => {
    e.preventDefault();
    nameAction.run(async () => {
      await patch("/api/auth/me", { name });
      await onSaved();
      toast("Name updated");
    });
  };
  const savePassword = (e: FormEvent) => {
    e.preventDefault();
    pwAction.run(async () => {
      if (password.length < 8) throw new Error("Password must be at least 8 characters");
      await patch("/api/auth/me", { currentPassword: current, password });
      setCurrent("");
      setPassword("");
      toast("Password changed");
    });
  };
  return (
    <>
      <section className="card section">
        <h2>Profile</h2>
        {user.email && <p className="section-desc">Signed in as {user.email}</p>}
        <form className="form-row" onSubmit={saveName}>
          <div className="grow narrow">
            <label className="field-label" htmlFor="acc-name">Name</label>
            <input id="acc-name" className="input" value={name} onChange={e => setName(e.target.value)} required autoComplete="name" />
          </div>
          <Submit busy={nameAction.busy} disabled={!name.trim() || name.trim() === user.name}>Save</Submit>
        </form>
        <ErrorLine error={nameAction.error} />
      </section>
      {passkeys && <PasskeySettings email={user.email} />}
      {passwords && (
        <section className="card section">
          <h2>Password</h2>
          {passkeys && <p className="section-desc">Passkeys are safer than passwords. If you keep a password, make it long and unique to this site.</p>}
          <form className="stack narrow" onSubmit={savePassword}>
            <div>
              <label className="field-label" htmlFor="acc-current">Current password</label>
              <input id="acc-current" className="input" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required />
            </div>
            <div>
              <label className="field-label" htmlFor="acc-new">New password</label>
              <input id="acc-new" className="input" type="password" autoComplete="new-password" minLength={8} placeholder="At least 8 characters" value={password} onChange={e => setPassword(e.target.value)} required />
            </div>
            <ErrorLine error={pwAction.error} />
            <div><Submit busy={pwAction.busy}>Change password</Submit></div>
          </form>
        </section>
      )}
    </>
  );
}

interface TokenRow {
  workspace_id: string | null;
  base_id: string | null;
  level: TokenLevel;
  expires_at: number;
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

function CopyBox({ value, label }: { value: string; label: string }) {
  return (
    <div className="copy-box">
      <code aria-label={label}>{value}</code>
      <Button
        icon="copy"
        onClick={() => {
          copyText(value);
          toast("Copied to clipboard");
        }}
      >
        Copy
      </Button>
    </div>
  );
}

function Tokens({ workspaces }: { workspaces: WorkspaceInfo[] }) {
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "");
  const [baseId, setBaseId] = useState("");
  const [bases, setBases] = useState<BaseRow[]>();
  const [level, setLevel] = useState<TokenLevel>("read");
  const [days, setDays] = useState(90);
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    get<BaseRow[]>(`/api/workspaces/${workspaceId}/bases`).then(rows => {
      if (live) setBases(rows);
    }).catch(e => { if (live) toastError(e); });
    return () => { live = false; };
  }, [workspaceId]);
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const action = useAction();
  const load = () => get<TokenRow[]>("/api/tokens").then(setTokens);
  useEffect(() => {
    load().catch(e => {
      toastError(e);
      setTokens([]);
    });
  }, []);
  const create = (e: FormEvent) => {
    e.preventDefault();
    action.run(async () => {
      const r = await post<{ id: string; token: string }>("/api/tokens", { name: name.trim() || "API token", workspaceId, baseId: baseId || undefined, level, days });
      setCreated(r.token);
      setName("");
      await load();
    });
  };
  const remove = async (t: TokenRow) => {
    if (!confirmDialog(`Delete the token "${t.name}"? Apps using it stop working immediately.`)) return;
    try {
      await del(`/api/tokens/${t.id}`);
      setTokens(list => list?.filter(x => x.id !== t.id) ?? null);
    } catch (e) {
      toastError(e);
    }
  };
  const origin = location.origin;
  return (
    <>
      <section className="card section">
        <h2>Personal access tokens</h2>
        <p className="section-desc">REST and MCP tokens cannot exceed your current permanent access. Temporary grants do not apply.</p>
        <form className="stack" onSubmit={create}>
          <div className="grow narrow">
            <label className="field-label" htmlFor="tok-name">Token name</label>
            <input id="tok-name" className="input" placeholder="For example: Zapier sync" value={name} onChange={e => setName(e.target.value)} />
          </div>
          <label>Workspace<Combobox required value={workspaceId} onValueChange={value => {
            if (value === workspaceId) return;
            setWorkspaceId(value); setBaseId(""); setBases(undefined);
          }} options={workspaces.map(w => ({ value: w.id, label: w.name }))} /></label>
          <label>Base<Combobox value={baseId} onValueChange={setBaseId} options={[
            { value: "", label: "All accessible bases in this workspace" },
            ...(bases ?? []).map(b => ({ value: b.id, label: b.name })),
          ]} /></label>
          <label>Access<Combobox value={level} onValueChange={value => setLevel(value as TokenLevel)} options={[
            { value: "read", label: "Read only" },
            { value: "write", label: "Read and edit records" },
            { value: "schema", label: "Records, schema, sharing and automations" },
          ]} /></label>
          <label>Lifetime in days<input className="input" type="number" min={1} max={365} required value={days || ""} onChange={e => setDays(Number(e.target.value))} /></label>
          <div><Submit busy={action.busy} disabled={!workspaceId || !bases}>Create token</Submit></div>
        </form>
        <ErrorLine error={action.error} />
        {created && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="banner warn">
              <Icon name="eye" />
              <span className="grow">Copy this token now. It is shown only once and cannot be recovered.</span>
            </div>
            <CopyBox value={created} label="New API token" />
          </div>
        )}
        {tokens === null ? (
          <Spinner />
        ) : tokens.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No tokens yet.</p>
        ) : (
          <div className="list">
            {tokens.map(t => (
              <div key={t.id} className="list-row">
                <div className="grow">
                  <div className="list-title">{t.name}</div>
                  <div className="list-sub">{t.level} · {t.workspace_id ? workspaces.find(w => w.id === t.workspace_id)?.name ?? t.workspace_id : "All workspaces"} · {t.base_id ?? "All accessible bases"}</div>
                  <div className="list-sub">{t.expires_at <= Date.now() ? "Expired" : "Expires"} {fmtDate(t.expires_at)}</div>
                  <div className="list-sub">Created {fmtDate(t.created_at)}, {t.last_used_at ? `last used ${fmtDate(t.last_used_at)}` : "never used"}</div>
                </div>
                <Button small variant="danger" icon="trash" onClick={() => remove(t)}>Delete</Button>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="card section">
        <h2>Using the API</h2>
        <p className="section-desc">Send the token as a Bearer header. List your bases, then read records of a table by its name.</p>
        <pre className="code-block">{`curl -H "Authorization: Bearer $TOKEN" ${origin}/api/v1/bases\n\ncurl -H "Authorization: Bearer $TOKEN" "${origin}/api/v1/<baseId>/<table name>"`}</pre>
      </section>
    </>
  );
}

function Members({ ws, meId, onChanged }: { ws: WorkspaceInfo; meId: string; onChanged: () => Promise<void> }) {
  const isOwner = ws.role === "owner";
  const manage = can(ws.role, "members");
  const options = roles.filter(role => isOwner || !can(role, "members"))
    .map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
  const [members, setMembers] = useState<Member[] | null>(null);
  const [wsName, setWsName] = useState(ws.name);
  const [inviteRole, setInviteRole] = useState<Role>("editor");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const renameAction = useAction();
  const inviteAction = useAction();
  const base = `/api/workspaces/${ws.id}`;
  const load = () => get<Member[]>(`${base}/members`).then(setMembers);
  useEffect(() => {
    load().catch(e => {
      toastError(e);
      setMembers([]);
    });
  }, [ws.id]);

  const rename = (e: FormEvent) => {
    e.preventDefault();
    renameAction.run(async () => {
      await patch(base, { name: wsName });
      await onChanged();
      toast("Workspace renamed");
    });
  };
  const invite = (e: FormEvent) => {
    e.preventDefault();
    inviteAction.run(async () => {
      const r = await post<{ id: string; url: string }>(`${base}/invites`, { role: inviteRole });
      setInviteUrl(r.url);
    });
  };
  const setRole = async (m: Member, role: Role) => {
    try {
      await patch(`${base}/members/${m.id}`, { role });
      setMembers(list => list?.map(x => (x.id === m.id ? { ...x, role } : x)) ?? null);
      if (m.id === meId) await onChanged();
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (m: Member) => {
    const self = m.id === meId;
    if (!confirmDialog(self ? `Leave "${ws.name}"? You will lose access to its bases.` : `Remove ${m.name} from "${ws.name}"?`)) return;
    try {
      await del(`${base}/members/${m.id}`);
      if (self) return router.navigate({ to: "/" });
      setMembers(list => list?.filter(x => x.id !== m.id) ?? null);
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <>
      {isOwner && (
        <section className="card section">
          <h2>Workspace</h2>
          <form className="form-row" onSubmit={rename}>
            <div className="grow narrow">
              <label className="field-label" htmlFor="ws-name">Workspace name</label>
              <input id="ws-name" className="input" value={wsName} onChange={e => setWsName(e.target.value)} required />
            </div>
            <Submit busy={renameAction.busy} disabled={!wsName.trim() || wsName.trim() === ws.name}>Rename</Submit>
          </form>
          <ErrorLine error={renameAction.error} />
        </section>
      )}
      {manage && (
        <section className="card section">
          <h2>Invite people</h2>
          <p className="section-desc">Members are unlimited and free. Anyone with the link can join within 7 days.</p>
          <form className="form-row" onSubmit={invite}>
            <div>
              <label className="field-label" htmlFor="inv-role">Role</label>
              <Combobox id="inv-role" className="input" value={inviteRole} onValueChange={value => setInviteRole(value as Role)} options={options} />
            </div>
            <Submit busy={inviteAction.busy}>Create invite link</Submit>
          </form>
          <ErrorLine error={inviteAction.error} />
          {inviteUrl && <CopyBox value={inviteUrl} label="Invite link" />}
        </section>
      )}
      <section className="card section">
        <h2>Members</h2>
        <p className="section-desc">Editors change records. Creators also manage tables and automations. Admins manage ordinary members. Owners control restricted bases and privileged roles.</p>
        {members === null ? (
          <Spinner />
        ) : (
          <div className="list">
            {members.map(m => (
              <div key={m.id} className="list-row">
                <Avatar name={m.name} size={32} />
                <div className="grow">
                  <div className="list-title">{m.name}{m.id === meId && <span className="muted"> (you)</span>}</div>
                  <div className="list-sub">{m.email}</div>
                </div>
                {isOwner || (manage && !can(m.role, "members")) ? (
                  <Combobox className="input" value={m.role} onValueChange={value => setRole(m, value as Role)} aria-label={`Role of ${m.name}`} options={options} />
                ) : (
                  <span className="role-chip">{m.role}</span>
                )}
                {(isOwner || (manage && !can(m.role, "members")) || m.id === meId) && (
                  <Button small variant="ghost" onClick={() => remove(m)} aria-label={m.id === meId ? "Leave workspace" : `Remove ${m.name}`}>
                    {m.id === meId ? "Leave" : "Remove"}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

interface MailInfo {
  system: { available: boolean; from: string | null };
  secretKey: boolean;
  providers: { provider: "resend" | "smtp"; fromAddress: string; fromName: string | null; settings: { host?: string; port?: number; security?: string; username?: string }; last4: string; updatedAt: number }[];
}

function MailSettings({ ws }: { ws: WorkspaceInfo }) {
  const [info, setInfo] = useState<MailInfo | null>(null);
  const [error, setError] = useState("");
  const base = `/api/workspaces/${ws.id}/mail`;
  const load = () => get<MailInfo>(base).then(setInfo).catch(e => setError(message(e)));
  useEffect(() => {
    if (ws.role === "owner") load();
  }, [ws.id]);
  if (ws.role !== "owner") return <div className="page-note">Only workspace owners can set up email sending.</div>;
  if (error) return <ErrorLine error={error} />;
  if (!info) return <Spinner />;
  return (
    <>
      <section className="card section">
        <h2>System email</h2>
        <p className="section-desc" style={{ margin: 0 }}>
          {info.system.available ? `This server sends system email from ${info.system.from} through Cloudflare Email Service. Automations can use it without any setup.` : "This server has no system email. Set up Resend or SMTP below, or ask the person who runs the server to add Cloudflare Email Service."}
        </p>
      </section>
      {!info.secretKey && <div className="page-err">The server has no SECRET_KEY setting, so mail credentials cannot be stored. Set SECRET_KEY to a long random value and restart.</div>}
      <ProviderForm ws={ws} provider="resend" saved={info.providers.find(p => p.provider === "resend")} disabled={!info.secretKey} onChanged={load} />
      <ProviderForm ws={ws} provider="smtp" saved={info.providers.find(p => p.provider === "smtp")} disabled={!info.secretKey} onChanged={load} />
    </>
  );
}

function ProviderForm({ ws, provider, saved, disabled, onChanged }: { ws: WorkspaceInfo; provider: "resend" | "smtp"; saved?: MailInfo["providers"][number]; disabled: boolean; onChanged: () => Promise<void> }) {
  const [from, setFrom] = useState(saved?.fromAddress ?? "");
  const [fromName, setFromName] = useState(saved?.fromName ?? "");
  const [secret, setSecret] = useState("");
  const [host, setHost] = useState(saved?.settings.host ?? "");
  const [port, setPort] = useState(String(saved?.settings.port ?? 587));
  const [security, setSecurity] = useState(saved?.settings.security ?? "starttls");
  const [username, setUsername] = useState(saved?.settings.username ?? "");
  const [testTo, setTestTo] = useState("");
  const action = useAction();
  const testAction = useAction();
  const base = `/api/workspaces/${ws.id}/mail`;
  const save = (e: FormEvent) => {
    e.preventDefault();
    action.run(async () => {
      await api("PUT", base, { provider, fromAddress: from, fromName, secret: secret || undefined, settings: provider === "smtp" ? { host, port: Number(port), security, username } : undefined });
      setSecret("");
      await onChanged();
      toast(provider === "resend" ? "Resend saved" : "SMTP saved");
    });
  };
  const remove = () =>
    action.run(async () => {
      if (!confirmDialog(`Remove the ${provider === "resend" ? "Resend" : "SMTP"} settings? Email steps that use them start failing.`)) return;
      await api("PUT", base, { provider, remove: true });
      await onChanged();
    });
  const test = () =>
    testAction.run(async () => {
      const r = await post<{ to: string }>(`${base}/test`, { provider, to: testTo || undefined });
      toast(`Test email sent to ${r.to}`);
    });
  return (
    <section className="card section">
      <h2>{provider === "resend" ? "Resend" : "SMTP"}</h2>
      <p className="section-desc">
        {provider === "resend" ? "Send with your Resend account: an API key and a sender address on a domain you verified in Resend." : "Send through any mail server: your company mail, Gmail with an app password, or a mail service such as Amazon SES."}
        {saved && ` Saved ${fmtDate(saved.updatedAt)}.`}
      </p>
      <form className="stack narrow" onSubmit={save}>
        {provider === "smtp" && (
          <>
            <div className="form-row">
              <div className="grow"><label className="field-label">Host</label><input className="input" value={host} onChange={e => setHost(e.target.value)} placeholder="smtp.example.com" required /></div>
              <div style={{ width: 90 }}><label className="field-label">Port</label><input className="input" value={port} onChange={e => setPort(e.target.value)} inputMode="numeric" required /></div>
            </div>
            <label className="field-label">Security</label>
            <Combobox className="input" value={security} onValueChange={value => setSecurity(value)} options={[{ value: "starttls", label: "STARTTLS (usually port 587)" }, { value: "tls", label: "TLS (usually port 465)" }, { value: "none", label: "None (only for servers on your own network)" }]} />
            <label className="field-label">Username</label>
            <input className="input" value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" />
          </>
        )}
        <label className="field-label">{provider === "resend" ? "API key" : "Password"}</label>
        <input className="input" type="password" value={secret} onChange={e => setSecret(e.target.value)} placeholder={saved ? `Saved, ends in ${saved.last4}` : ""} autoComplete="new-password" />
        <label className="field-label">From address</label>
        <input className="input" type="email" value={from} onChange={e => setFrom(e.target.value)} placeholder="automations@example.com" required />
        <label className="field-label">From name</label>
        <input className="input" value={fromName} onChange={e => setFromName(e.target.value)} placeholder={productName} />
        <ErrorLine error={action.error} />
        <div className="row">
          <Submit busy={action.busy} disabled={disabled}>Save</Submit>
          {saved && <button type="button" className="btn btn-danger" onClick={remove}>Remove</button>}
        </div>
      </form>
      {saved && (
        <div className="form-row" style={{ marginTop: 12 }}>
          <div className="grow narrow"><input className="input" value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="Send a test email to (default: you)" aria-label="Test email address" /></div>
          <button type="button" className="btn" onClick={test} disabled={testAction.busy}>{testAction.busy && <Spinner size={14} />} Send test email</button>
        </div>
      )}
      <ErrorLine error={testAction.error} />
    </section>
  );
}
