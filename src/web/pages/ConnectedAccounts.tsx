import { useEffect, useState } from "react";
import { get, post } from "../api";
import { Button } from "../ui";
import { ErrorLine, Submit, useAction } from "./formParts";
import { PasskeyProof } from "./Passkeys";

type Connections = {
  providers: { id: string; label: string; linked: boolean }[];
  method: "password" | "code" | "oidc";
};

export function ConnectedAccounts({ email }: { email: string }) {
  const [data, setData] = useState<Connections>();
  const [selected, setSelected] = useState("");
  const [credential, setCredential] = useState("");
  const [sent, setSent] = useState(false);
  const [viaPasskey, setViaPasskey] = useState(false);
  const action = useAction();
  useEffect(() => {
    let live = true;
    get<Connections>("/api/auth/oidc/connections").then(result => { if (live) setData(result); })
      .catch(() => { if (live) action.setError("Could not load connected accounts."); });
    return () => { live = false; };
  }, []);
  if (!data?.providers.length && !action.error) return null;
  const provider = data?.providers.find(item => item.id === selected);
  const password = data?.method === "password";
  return <section className="card section">
    <h2>Connected accounts</h2>
    <p className="section-desc">Connect an identity you control to use it for sign-in. Anyone with access to that identity can open your account.</p>
    {data?.providers.map(item => <div key={item.id} className="list-row">
      <span className="grow">{item.label}</span>
      {item.linked ? <span className="small muted">Connected</span> : <Button small disabled={action.busy} onClick={() => {
        setSelected(selected === item.id ? "" : item.id);
        setCredential("");
        action.setError("");
      }}>{item.id === selected ? "Cancel" : "Connect"}</Button>}
    </div>)}
    {provider && <form className="stack narrow" onSubmit={e => {
      e.preventDefault();
      void action.run(async () => {
        const { url } = await post<{ url: string }>("/api/auth/oidc/connect", { id: provider.id, credential: viaPasskey ? "passkey" : credential });
        window.location.assign(url);
      });
    }}>
      {viaPasskey ? <p className="small muted">Confirmed with your passkey.</p> : <>
      <PasskeyProof disabled={action.busy} onConfirmed={() => setViaPasskey(true)} />
      {data?.method === "code" && <div><Button disabled={action.busy} onClick={() => void action.run(async () => {
        await post("/api/auth/code", { email });
        setSent(true);
      })}>{sent ? "Resend code" : "Send sign-in code"}</Button></div>}
      {data?.method === "oidc" ? <p className="small muted">Sign in with OpenID Connect within five minutes before connecting a provider.</p> : <div>
        <label className="field-label" htmlFor="connect-proof">{password ? "Current password" : "Sign-in code"}</label>
        <input id="connect-proof" className="input" required type={password ? "password" : "text"} autoComplete={password ? "current-password" : "one-time-code"}
          value={credential} onChange={e => setCredential(e.target.value)} />
      </div>}</>}
      <div><Submit busy={action.busy}>Continue with {provider.label}</Submit></div>
    </form>}
    <ErrorLine error={action.error} />
  </section>;
}
