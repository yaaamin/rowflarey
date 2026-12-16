import { useEffect, useState } from "react";
import type { BaseRow } from "../../shared/workspaces";
import { del, get, post } from "../api";
import { Combobox } from "../Combobox";
import { Button, confirmDialog, Spinner } from "../ui";
import { ErrorLine, Submit, useAction } from "./formParts";

type Account = {
  id: string; name: string; base_id: string; level: "read" | "write"; expires_at: number; restricted: number;
};
type Issued = { id: string; token: string; expiresAt: number };

export function ServiceAccounts({ workspaceId }: { workspaceId: string }) {
  const root = `/api/workspaces/${workspaceId}`;
  const path = `${root}/service-accounts`;
  const [data, setData] = useState<{ bases: BaseRow[]; accounts: Account[] }>();
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [baseId, setBaseId] = useState("");
  const [level, setLevel] = useState<Account["level"]>("read");
  const [days, setDays] = useState(90);
  const [rotating, setRotating] = useState<Account>();
  const [issued, setIssued] = useState<Issued>();
  const [copyStatus, setCopyStatus] = useState("");
  const action = useAction();

  useEffect(() => {
    let live = true;
    Promise.all([get<BaseRow[]>(`${root}/bases`), get<{ accounts: Account[] }>(path)])
      .then(([bases, { accounts }]) => { if (live) setData({ bases, accounts }); })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [root, path]);

  if (error) return <ErrorLine error={error} />;
  if (!data) return <Spinner size={20} />;
  const { bases, accounts } = data;
  const available = bases.filter(b => !b.restricted);
  const issue = async () => {
    const result = rotating
      ? await post<Issued>(`${path}/${rotating.id}/rotate`, { days })
      : await post<Issued>(path, { name: name.trim(), baseId, level, days });
    setIssued(result);
    setCopyStatus("");
    setRotating(undefined);
    setName(""); setBaseId(""); setLevel("read"); setDays(90);
    const updated: Account = rotating
      ? { ...rotating, expires_at: result.expiresAt }
      : { id: result.id, name: name.trim(), base_id: baseId, level, expires_at: result.expiresAt, restricted: 0 };
    setData({ bases, accounts: [updated, ...accounts.filter(a => a.id !== updated.id)] });
  };
  const revoke = (account: Account) => {
    if (!confirmDialog(`Revoke "${account.name}"? Its token will stop working immediately.`)) return;
    void action.run(async () => {
      await del(`${path}/${account.id}`);
      setData({ bases, accounts: accounts.filter(a => a.id !== account.id) });
    });
  };

  return <section className="card section">
    <h2>Service accounts</h2>
    <p className="section-desc">Only permanent workspace owners can manage service accounts. Each token gives an integration REST API v1 access to one unrestricted base.</p>
    {issued ? <div className="stack">
      <p className="banner warn" role="status">Save this token now. You cannot view it again after you dismiss it.</p>
      <div className="copy-box">
        <input className="input grow" aria-label="New service account token" readOnly value={issued.token} onFocus={e => e.target.select()} />
        <Button icon="copy" onClick={async () => {
          try { await navigator.clipboard.writeText(issued.token); setCopyStatus("Copied to clipboard."); }
          catch { setCopyStatus("Select the token and copy it manually."); }
        }}>Copy</Button>
      </div>
      <span role="status">{copyStatus}</span>
      <div><Button onClick={() => setIssued(undefined)}>Dismiss token</Button></div>
    </div> : !available.length && !rotating ? <p className="muted">Create an unrestricted base before adding a service account.</p> :
      <form className="stack" onSubmit={e => { e.preventDefault(); void action.run(issue); }}>
        {rotating ? <p className="banner warn">Rotating the token for "{rotating.name}" invalidates its current token immediately.</p> : <>
          <label className="field-label narrow">Account name<input className="input" required maxLength={120} placeholder="Reporting integration" value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="field-label">Base<Combobox required value={baseId} onValueChange={setBaseId} options={[
            { value: "", label: "Select a base" }, ...available.map(b => ({ value: b.id, label: b.name })),
          ]} /></label>
          <label className="field-label">Access<Combobox value={level} onValueChange={value => setLevel(value === "write" ? "write" : "read")} options={[
            { value: "read", label: "Read only" }, { value: "write", label: "Read and edit records" },
          ]} /></label>
        </>}
        <label className="field-label narrow">Token lifetime in days<input className="input" type="number" min={1} max={365} required value={days || ""} onChange={e => setDays(Number(e.target.value))} /></label>
        <div className="form-row">
          <Submit busy={action.busy} disabled={!rotating && (!name.trim() || !baseId)}>{rotating ? "Rotate token" : "Create service account"}</Submit>
          {rotating && <Button type="button" disabled={action.busy} onClick={() => { setRotating(undefined); action.setError(""); }}>Cancel</Button>}
        </div>
      </form>}
    <ErrorLine error={action.error} />
    {accounts.length === 0 ? <p className="muted">No service accounts yet.</p> : <div className="list">
      {accounts.map(account => <div className="list-row" key={account.id}>
        <div className="grow">
          <div className="list-title">{account.name}</div>
          <div className="list-sub">{bases.find(b => b.id === account.base_id)?.name ?? account.base_id} · {account.level === "read" ? "Read only" : "Read and edit records"}</div>
          <div className="list-sub">{account.restricted ? "Paused on restricted base · " : ""}{account.expires_at <= Date.now() ? "Expired" : "Expires"} {new Date(account.expires_at).toLocaleDateString()}</div>
        </div>
        {!issued && !rotating && <div className="form-row">
          <Button small disabled={action.busy || !!account.restricted} onClick={() => { setRotating(account); action.setError(""); }}>Rotate token</Button>
          <Button small variant="danger" disabled={action.busy} onClick={() => revoke(account)}>Revoke</Button>
        </div>}
      </div>)}
    </div>}
  </section>;
}
