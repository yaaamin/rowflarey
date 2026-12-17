// Passkeys in account settings, the prompt after a password or code sign-in, and passkey confirmation for sensitive changes.
import { useEffect, useState, type FormEvent } from "react";
import { del, patch, post } from "../api";
import {
  addPasskey, cancelled, confirmWithPasskey, loadPasskeys, passkeyError, passkeysSupported, snoozePasskeyPrompt,
  type Passkey, type PasskeyAccount,
} from "../passkeys";
import { Button, confirmDialog, Icon, Modal, Spinner } from "../ui";
import { toast } from "../toast";
import { ErrorLine, Submit, useAction } from "./formParts";

const fmtDate = (ts: number | null) => (ts ? new Date(ts).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "never");

/** Runs a passkey step; a dialog the person cancelled is not an error. */
async function passkeyStep(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    if (cancelled(e)) return;
    throw new Error(passkeyError(e));
  }
}

const WHY = "A passkey uses your fingerprint, face or device PIN instead of a password. It cannot be phished, guessed or leaked in a data breach.";

/** Proves identity, then creates a passkey on this device. */
function AddPasskey({ account, email, onAdded, onCancel }: { account: PasskeyAccount; email: string; onAdded: (p: Passkey) => void; onCancel?: () => void }) {
  const [credential, setCredential] = useState("");
  const [sent, setSent] = useState(false);
  const action = useAction();
  const create = (proof: string) => action.run(() => passkeyStep(async () => onAdded(await addPasskey(proof))));
  if (account.passkeys.length) {
    return <div className="stack">
      <p className="small muted">Confirm with one of your passkeys, then create the new one.</p>
      <ErrorLine error={action.error} />
      <div className="row">
        <Button variant="primary" disabled={action.busy} onClick={() => void action.run(() => passkeyStep(async () => {
          await confirmWithPasskey();
          onAdded(await addPasskey("passkey"));
        }))}>{action.busy && <Spinner size={14} />} Confirm and create passkey</Button>
        {onCancel && <Button onClick={onCancel} disabled={action.busy}>Cancel</Button>}
      </div>
    </div>;
  }
  if (account.method === "oidc") {
    return <p className="small muted">Your account signs in through an identity provider. Set up passkeys with that provider instead.</p>;
  }
  const password = account.method === "password";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void create(credential);
  };
  return <form className="stack narrow" onSubmit={submit}>
    {!password && <div><Button disabled={action.busy} onClick={() => void action.run(async () => {
      await post("/api/auth/code", { email });
      setSent(true);
    })}>{sent ? "Send another code" : "Send a code to my email"}</Button></div>}
    <div>
      <label className="field-label" htmlFor="passkey-proof">{password ? "Confirm your current password" : "Code from the email"}</label>
      <input id="passkey-proof" className="input" required type={password ? "password" : "text"} autoComplete={password ? "current-password" : "one-time-code"}
        value={credential} onChange={e => setCredential(e.target.value)} />
    </div>
    <ErrorLine error={action.error} />
    <div className="row">
      <Submit busy={action.busy} disabled={!credential}>Create passkey</Submit>
      {onCancel && <Button onClick={onCancel} disabled={action.busy}>Cancel</Button>}
    </div>
  </form>;
}

function PasskeyRow({ item, onChanged }: { item: Passkey; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);
  const action = useAction();
  const rename = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await patch(`/api/auth/passkeys/${encodeURIComponent(item.id)}`, { name });
      setEditing(false);
      await onChanged();
    });
  };
  const remove = () => {
    if (!confirmDialog(`Remove the passkey "${item.name}"? You can no longer sign in with it. Also delete it from your device or password manager.`)) return;
    void action.run(async () => {
      await del(`/api/auth/passkeys/${encodeURIComponent(item.id)}`);
      await onChanged();
      toast("Passkey removed");
    });
  };
  return <div className="list-row">
    <Icon name="shield" size={18} />
    {editing ? <form className="form-row grow" onSubmit={rename}>
      <input className="input grow" aria-label="Passkey name" value={name} maxLength={60} required autoFocus onChange={e => setName(e.target.value)} />
      <Submit busy={action.busy} disabled={!name.trim()}>Save</Submit>
      <Button onClick={() => { setEditing(false); setName(item.name); }}>Cancel</Button>
    </form> : <div className="grow">
      <div className="list-title">{item.name}</div>
      <div className="list-sub">Added {fmtDate(item.createdAt)}, last used {fmtDate(item.lastUsedAt)}{item.synced ? " · Synced across your devices" : ""}</div>
    </div>}
    {!editing && <>
      <Button small variant="ghost" icon="edit" onClick={() => setEditing(true)} disabled={action.busy}>Rename</Button>
      <Button small variant="danger" icon="trash" onClick={remove} disabled={action.busy}>Remove</Button>
    </>}
    {action.error && <div className="grow"><ErrorLine error={action.error} /></div>}
  </div>;
}

/** Settings > Account: the account's passkeys, with a strong recommendation while the account relies on a password. */
export function PasskeySettings({ email }: { email: string }) {
  const [account, setAccount] = useState<PasskeyAccount>();
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const load = () => loadPasskeys().then(setAccount);
  useEffect(() => {
    load().catch(e => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const supported = passkeysSupported();
  return <section className="card section">
    <h2>Passkeys</h2>
    {error ? <ErrorLine error={error} /> : !account ? <Spinner /> : <>
      {!account.passkeys.length && account.method !== "oidc" && <div className="banner">
        <Icon name="shield" />
        <span className="grow"><strong>We strongly recommend adding a passkey.</strong> {WHY} It becomes the way you sign in, and your {account.password ? "password" : "email code"} stays as a backup.</span>
      </div>}
      {!!account.passkeys.length && <p className="section-desc">Sign in with a passkey instead of your {account.password ? "password" : "email code"}. {account.password ? "Keep your password only as a backup and don't reuse it elsewhere." : ""}</p>}
      {!!account.passkeys.length && <div className="list">
        {account.passkeys.map(item => <PasskeyRow key={item.id} item={item} onChanged={load} />)}
      </div>}
      {!supported ? <p className="small muted">This browser cannot create passkeys. Use a current version of Chrome, Edge, Firefox or Safari.</p>
        : adding ? <AddPasskey account={account} email={email} onCancel={() => setAdding(false)} onAdded={async () => {
          setAdding(false);
          await load();
          toast("Passkey added. Use it next time you sign in.");
        }} />
        : account.method !== "oidc" || account.passkeys.length ? <div><Button variant={account.passkeys.length ? "default" : "primary"} icon="plus" onClick={() => setAdding(true)}>
          {account.passkeys.length ? "Add another passkey" : "Add a passkey"}
        </Button></div> : <p className="small muted">Your account signs in through an identity provider. Set up passkeys with that provider instead.</p>}
    </>}
  </section>;
}

/** Shown once after a password or code sign-in while the account has no passkey. "Not now" hides it for 14 days. */
export function PasskeyPrompt({ email, onClose }: { email: string; onClose: () => void }) {
  const [account, setAccount] = useState<PasskeyAccount>();
  useEffect(() => {
    loadPasskeys().then(setAccount).catch(onClose);
  }, []);
  const later = () => {
    void snoozePasskeyPrompt().catch(() => undefined);
    onClose();
  };
  if (!passkeysSupported() || (account && (account.method === "oidc" || account.passkeys.length))) return null;
  return <Modal title="Sign in faster and safer with a passkey" width={480} onClose={later}>
    <div className="stack">
      <p>{WHY}</p>
      <p className="small muted">Next time, choose <strong>Sign in with a passkey</strong>. Your {account?.password === false ? "email code" : "password"} still works as a backup.</p>
      {!account ? <Spinner /> : <AddPasskey account={account} email={email} onAdded={() => {
        toast("Passkey added. Use it next time you sign in.");
        onClose();
      }} />}
      <div><Button variant="ghost" onClick={later}>Not now</Button></div>
    </div>
  </Modal>;
}

/** "Use a passkey instead" for forms that ask for the current password or code. Renders nothing without a passkey. */
export function PasskeyProof({ onConfirmed, disabled }: { onConfirmed: () => void; disabled?: boolean }) {
  const [available, setAvailable] = useState(false);
  const action = useAction();
  useEffect(() => {
    if (!passkeysSupported()) return;
    let live = true;
    loadPasskeys().then(a => { if (live) setAvailable(a.passkeys.length > 0); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  if (!available) return null;
  return <div className="stack">
    <div><Button icon="shield" disabled={disabled || action.busy} onClick={() => void action.run(() => passkeyStep(async () => {
      await confirmWithPasskey();
      onConfirmed();
    }))}>{action.busy && <Spinner size={14} />} Confirm with a passkey instead</Button></div>
    <ErrorLine error={action.error} />
  </div>;
}
