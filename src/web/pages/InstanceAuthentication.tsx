import { useEffect, useState, type ReactNode } from "react";
import { callbackUrl, googleIssuer, microsoftIssuer, type AuthDraft, type AuthEditor, type AuthForm, type Connector } from "../../shared/instance-auth";
import { get, post } from "../api";
import { Combobox } from "../Combobox";
import { Button, Checkbox, copyText, DialogPresence, Modal, Spinner } from "../ui";
import { ErrorLine, Submit, useAction } from "./formParts";
import { PasskeyProof } from "./Passkeys";

const endpoint = "/api/admin/instance/authentication";
const names = { google: "Google", microsoft: "Microsoft", custom: "OpenID Connect" };
type Entry = Connector & { clientSecret: string };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="narrow field-label">{label}{children}</label>;
}

export function InstanceAuthentication({ email }: { email: string }) {
  const [editor, setEditor] = useState<AuthEditor>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    get<AuthEditor>(endpoint).then(r => { if (live) setEditor(r); }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, []);
  if (editor?.hasKey && !editor.locked) return <Editor editor={editor} email={email} />;
  return <section className="card section">
    <h2>Authentication</h2>
    {error ? <ErrorLine error={error} /> : !editor ? <Spinner size={20} />
      : <p className="section-desc">{editor.locked ? "This deployment requires OpenID Connect. Local sign-in is disabled." : "Ask the operator to set SECRET_KEY so Rowflare can encrypt sign-in settings."}</p>}
  </section>;
}

function ConnectorDialog({ initial, base, previous, items, close, save }: {
  initial: Entry; base: string; previous?: Connector; items: Entry[]; close: () => void; save: (entry: Entry) => void;
}) {
  const [item, setItem] = useState(initial);
  const [error, setError] = useState("");
  const saved = !!previous;
  const editing = items.some(c => c.id === item.id);
  const keepSecret = previous?.client === item.client.trim();
  const change = (patch: Partial<Entry>) => { setItem(old => ({ ...old, ...patch })); setError(""); };
  const url = callbackUrl(base, item.id);
  const tenant = item.issuer.split("/")[3] ?? "";
  const submit = () => {
    const entry = { ...item, label: item.label.trim(), client: item.client.trim(), issuer: item.issuer.trim() };
    if (!entry.label || !entry.client) return setError("Enter a button name and client ID.");
    if (items.some(c => c.id !== entry.id && (c.label.toLowerCase() === entry.label.toLowerCase() || c.issuer === entry.issuer))) {
      return setError("Use a different button name and issuer for each connector.");
    }
    if (item.kind === "custom" && !entry.issuer.startsWith("https://")) return setError("Enter an HTTPS issuer URL.");
    if (item.kind === "microsoft" && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(tenant)) return setError("Enter a directory ID in UUID format.");
    save(entry);
  };
  return <Modal title={`${editing ? "Edit" : "Add"} ${names[item.kind]} connector`} onClose={close} footer={<>
    <Button onClick={close}>Cancel</Button>
    <Button type="submit" form="connector-form" variant="primary">{editing ? "Save changes" : "Add connector"}</Button>
  </>}>
    <form id="connector-form" className="stack connector-fields" onSubmit={e => { e.preventDefault(); submit(); }}>
    <p className="muted small">Register this redirect URI with the provider. Use Test and review on the Instance page to activate your changes.</p>
    <Field label="Sign-in button name"><input className="input" required maxLength={60} value={item.label} onChange={e => change({ label: e.target.value })} /></Field>
    {item.kind === "microsoft" && <>
      <Field label="Directory (tenant) ID"><input className="input" required readOnly={saved} value={tenant} onChange={e => change({ issuer: microsoftIssuer(e.target.value.trim().toLowerCase()) })} /></Field>
      <p className="small muted">Use a single-tenant Entra web app. Users first connect Microsoft under Settings &gt; Account.</p>
    </>}
    {item.kind === "custom" && <>
      <Field label="Issuer URL"><input type="url" className="input" required readOnly={saved} value={item.issuer} onChange={e => change({ issuer: e.target.value })} /></Field>
      <p className="small muted">Use an issuer trusted to verify account emails and require MFA. Test with your administrator email.</p>
    </>}
    <div>
      <label className="field-label" htmlFor={`callback-${item.id}`}>Redirect URI</label>
      <div className="row">
        <input id={`callback-${item.id}`} className="input grow" readOnly value={base ? url : ""} onFocus={e => e.target.select()} />
        <Button type="button" disabled={!base} onClick={() => copyText(url)}>Copy</Button>
      </div>
    </div>
    <Field label="Client ID"><input className="input" required value={item.client} onChange={e => change({ client: e.target.value })} /></Field>
    <Field label="Client secret"><input className="input" type="password" autoComplete="new-password" required={!keepSecret} value={item.clientSecret}
      placeholder={keepSecret ? "Leave blank to keep the saved secret" : ""} onChange={e => change({ clientSecret: e.target.value })} /></Field>
    {item.kind === "custom" && <Field label="MFA assurance value, optional"><input className="input" value={item.acr} onChange={e => change({ acr: e.target.value })} /></Field>}
    <ErrorLine error={error} />
    </form>
  </Modal>;
}

function Editor({ editor, email }: { editor: AuthEditor; email: string }) {
  const [form, setForm] = useState(editor.settings);
  const [items, setItems] = useState<Entry[]>(() => editor.settings.connectors.map(c => ({ ...c, clientSecret: "" })));
  const [editing, setEditing] = useState<Entry>();
  const [draft, setDraft] = useState<AuthDraft>();
  const [token, setToken] = useState("");
  const [credential, setCredential] = useState("");
  const [mailSecret, setMailSecret] = useState("");
  const [sent, setSent] = useState(false);
  const [viaPasskey, setViaPasskey] = useState(false);
  const action = useAction();
  const update = (patch: Partial<AuthForm>) => setForm(old => ({ ...old, ...patch }));
  const add = (kind: Connector["kind"]) => {
    const issuer = kind === "google" ? googleIssuer : kind === "microsoft" ? microsoftIssuer("") : "";
    setEditing({ id: crypto.randomUUID(), kind, label: names[kind], issuer, client: "", clientSecret: "", acr: "" });
  };
  const submit = async () => {
    if (draft) {
      await post(`${endpoint}/activate`, { id: draft.id, token });
      if (draft.revoke) window.location.assign("/login");
      else window.location.reload();
      return;
    }
    setDraft(await post<AuthDraft>(`${endpoint}/draft`, { ...form, connectors: items, credential: viaPasskey ? "passkey" : credential, mailSecret }));
    setCredential("");
    setViaPasskey(false);
    setToken("");
  };
  const invalid = !form.password && !form.code;
  const disabled = action.busy || !!draft;
  return <>
    <DialogPresence>{editing && <ConnectorDialog initial={editing} items={items} base={editor.callback}
      previous={editor.settings.connectors.find(c => c.id === editing.id)} close={() => setEditing(undefined)}
      save={entry => {
        setItems(old => old.some(c => c.id === entry.id) ? old.map(c => c.id === entry.id ? entry : c) : [...old, entry]);
        setEditing(undefined);
      }} />}</DialogPresence>
    <form className="settings-main" onSubmit={e => { e.preventDefault(); void action.run(submit); }}>
    <fieldset className="settings-main instance-fields" disabled={disabled}>
      <section className="card section">
        <h2>Authentication</h2>
        <p className="section-desc">Users can choose any enabled sign-in method. Keep at least one email method available.</p>
        <label className="row"><Checkbox disabled={disabled} checked={form.password} onCheckedChange={password => update({ password })} /> Email and password</label>
        <label className="row"><Checkbox disabled={disabled} checked={form.code} onCheckedChange={code => update({ code })} /> Six-digit email code</label>
        {invalid && <ErrorLine error="Select at least one email method." />}
      </section>
      <section className="card section">
        <h2>Sign-in connectors</h2>
        <p className="section-desc">Each connector adds a separate sign-in button. Register its redirect URI with the provider before testing.</p>
        {!editor.callback && <p className="small muted">Open localhost:5173 for local development or set APP_URL to the public HTTPS address of this instance.</p>}
        {items.map(item => {
          const saved = editor.settings.connectors.find(c => c.id === item.id);
          const pending = !saved || saved.label !== item.label || saved.client !== item.client || saved.acr !== item.acr || !!item.clientSecret;
          return <div key={item.id} className="list-row">
            <div className="grow">
              <strong>{item.label}</strong>
              <div className="muted small">{item.issuer}{pending && " · Pending changes"}</div>
            </div>
            <Button small disabled={disabled} onClick={() => setEditing(item)} aria-label={`Edit ${item.label}`}>Edit</Button>
            <Button small disabled={disabled} onClick={() => setItems(items.filter(c => c.id !== item.id))} aria-label={`Remove ${item.label}`}>Remove</Button>
          </div>;
        })}
        <div className="form-row">
          {(["google", "microsoft", "custom"] as const).map(kind => <Button key={kind} type="button" icon="plus" onClick={() => add(kind)}
            disabled={!editor.callback || items.length >= 12 || (kind === "google" && items.some(c => c.kind === kind))}>
            {kind === "custom" ? "Custom OpenID Connect" : names[kind]}
          </Button>)}
        </div>
      </section>
      <section className="card section">
        <h2>Account email</h2>
        <p className="section-desc">Send sign-in codes, verification links and password resets. Workspace automation emails use separate settings.</p>
        <div className="stack narrow">
          <Field label="Email provider">
            <Combobox disabled={disabled} value={form.mail} onValueChange={value => {
              if (value === form.mail) return;
              setMailSecret("");
              update({ mail: value as AuthForm["mail"] });
            }} options={[
              { value: "deployment", label: "Use deployment mail" },
              { value: "off", label: "Off" },
              { value: "resend", label: "Resend" },
              { value: "smtp", label: "SMTP" },
            ]} />
          </Field>
          {form.code && form.mail === "off" && <ErrorLine error="Choose a mail provider to send sign-in codes." />}
          {(form.mail === "smtp" || form.mail === "resend") && <>
            <Field label="Sender address"><input type="email" required className="input" value={form.from} onChange={e => update({ from: e.target.value })} /></Field>
            {form.mail === "smtp" && <>
              <Field label="SMTP hostname"><input className="input" required value={form.host} onChange={e => update({ host: e.target.value })} /></Field>
              <Field label="Transport">
                <Combobox disabled={disabled} value={form.security} onValueChange={value => update({ security: value as AuthForm["security"] })} options={[
                  { value: "starttls", label: "STARTTLS on port 587" },
                  { value: "tls", label: "TLS on port 465" },
                ]} />
              </Field>
              <Field label="SMTP username"><input className="input" required value={form.username} onChange={e => update({ username: e.target.value })} /></Field>
            </>}
            <Field label={form.mail === "smtp" ? "SMTP password" : "Resend API key"}><input className="input" type="password" autoComplete="new-password" value={mailSecret}
              placeholder={editor.settings.mail === form.mail ? "Leave blank to keep the saved credential" : ""} onChange={e => setMailSecret(e.target.value)} /></Field>
          </>}
        </div>
      </section>
    </fieldset>
    <section className="card section">
      <h2>{draft ? "Review changes" : "Confirm changes"}</h2>
      {draft ? <>
        <p className="section-desc" role="status">Complete these checks within five minutes. Your current settings stay active until you confirm.</p>
        {draft.testMail && <Field label={`Confirmation sent to ${email}`}><input required className="input" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></Field>}
        {items.filter(item => draft.tests.includes(item.id)).map(item => <div key={item.id}>
          <a className="btn" target="_blank" rel="noopener noreferrer" href={`/api/auth/oidc/start?draft=${draft.id}&connector=${item.id}`}>Test {item.label}</a>
        </div>)}
        <p className="muted small">Activation invalidates outstanding sign-in codes and email links.{draft.revoke && " It also ends all browser sessions and revokes all personal API tokens."}</p>
      </> : <>
        <p className="section-desc">Confirm your identity to test the new settings before they take effect.</p>
        {viaPasskey ? <p className="small muted">Confirmed with your passkey.</p> : !editor.locked && <PasskeyProof disabled={action.busy} onConfirmed={() => setViaPasskey(true)} />}
        {viaPasskey ? null : editor.credential === "oidc" ? <p className="small muted">Sign in again using your current OpenID Connect provider before testing.</p> : <>
          {editor.credential === "code" && <div><Button type="button" disabled={action.busy} onClick={() => void action.run(async () => { await post("/api/auth/code", { email }); setSent(true); })}>{sent ? "Resend sign-in code" : "Send current sign-in code"}</Button></div>}
          <Field label={editor.credential === "password" ? "Current password" : "Current sign-in code"}>
            <input required className="input" type={editor.credential === "password" ? "password" : "text"} autoComplete={editor.credential === "password" ? "current-password" : "one-time-code"} value={credential} onChange={e => setCredential(e.target.value)} />
          </Field>
        </>}
      </>}
      <ErrorLine error={action.error} />
      <div className="form-row">
        <Submit busy={action.busy} disabled={invalid || (form.code && form.mail === "off") || (!!items.length && !editor.callback)}>{draft ? "Activate settings" : "Test and review"}</Submit>
        {draft && <Button type="button" disabled={action.busy} onClick={() => { setDraft(undefined); action.setError(""); }}>Edit settings</Button>}
      </div>
    </section>
    </form>
  </>;
}
