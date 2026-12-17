import { useEffect, useState } from "react";
import type { StorageEditor } from "../../shared/instance-storage";
import { get, post } from "../api";
import { Button, Spinner } from "../ui";
import { ErrorLine, Submit, useAction } from "./formParts";
import { PasskeyProof } from "./Passkeys";

const path = "/api/admin/instance/storage";

export function InstanceStorage({ email }: { email: string }) {
  const [editor, setEditor] = useState<StorageEditor>();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    get<StorageEditor>(path).then(data => { if (live) setEditor(data); })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, []);
  return <section className="card section">
    <h2>Attachment storage</h2>
    {error ? <ErrorLine error={error} /> : !editor ? <Spinner size={20} />
      : editor.locked ? <p className="section-desc">The deployment controls S3 storage. Remove all five S3 environment variables to manage storage here.</p>
      : !editor.hasKey ? <p className="section-desc">Set SECRET_KEY on the deployment to encrypt storage credentials.</p>
      : editing ? <StorageForm editor={editor} email={email} cancel={() => setEditing(false)} save={data => {
        setEditor(data); setSaved(true); setEditing(false);
      }} /> : <>
        <p className="section-desc" role="status">{saved && "Settings saved. "}{editor.settings
          ? `All workspaces use S3 bucket ${editor.settings.bucket} at ${editor.settings.endpoint} in ${editor.settings.region}.`
          : "All workspaces use the default R2 storage."}</p>
        <div><Button onClick={() => { setEditing(true); setSaved(false); }}>{editor.settings ? "Edit storage" : "Configure S3"}</Button></div>
      </>}
  </section>;
}

function StorageForm({ editor, email, cancel, save }: {
  editor: StorageEditor; email: string; cancel: () => void; save: (value: StorageEditor) => void;
}) {
  const [s3, setS3] = useState(true);
  const [sent, setSent] = useState(false);
  const [viaPasskey, setViaPasskey] = useState(false);
  const action = useAction();
  const submit = async (data: FormData) => {
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const settings = s3 ? { endpoint: value("endpoint"), bucket: value("bucket"), region: value("region") } : null;
    const { revision } = await post<{ revision: string }>(path, {
      revision: editor.revision, credential: data.get("credential") ?? "",
      settings: settings && { ...settings, accessKey: value("accessKey"), secret: value("secret") },
    });
    save({ ...editor, revision, settings });
  };
  return <form className="stack" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void action.run(() => submit(data));
  }}>
    <fieldset className="stack" disabled={action.busy}>
      {editor.settings && <label className="field-label narrow">Storage provider
        <select className="input" value={s3 ? "s3" : "r2"} onChange={e => setS3(e.target.value === "s3")}>
          <option value="s3">S3-compatible bucket</option><option value="r2">Default R2 storage</option>
        </select>
      </label>}
      {s3 && <>
        <p className="section-desc">Use a dedicated private bucket. Enter both keys each time you save. Rowflare checks that it can list the bucket before switching.</p>
        <label className="field-label narrow">HTTPS endpoint<input className="input" name="endpoint" type="url" required placeholder="https://s3.us-east-1.amazonaws.com" defaultValue={editor.settings?.endpoint} /></label>
        <label className="field-label narrow">Bucket name<input className="input" name="bucket" required defaultValue={editor.settings?.bucket} /></label>
        <label className="field-label narrow">Signing region<input className="input" name="region" required placeholder="us-east-1" defaultValue={editor.settings?.region} /></label>
        <label className="field-label narrow">Access key ID<input className="input" name="accessKey" autoComplete="off" required /></label>
        <label className="field-label narrow">Secret access key<input className="input" type="password" name="secret" autoComplete="new-password" required /></label>
      </>}
      <p className="section-desc">This change affects all workspaces. Rowflare does not move files. Copy existing attachments before switching or they will be unavailable.</p>
      {viaPasskey ? <><input type="hidden" name="credential" value="passkey" /><p className="muted small">Confirmed with your passkey.</p></>
        : <PasskeyProof disabled={action.busy} onConfirmed={() => setViaPasskey(true)} />}
      {viaPasskey ? null : editor.credential === "oidc" ? <p className="muted small">Sign in with OpenID Connect within five minutes before saving.</p> : <>
        {editor.credential === "code" && <div><Button type="button" onClick={() => void action.run(async () => {
          await post("/api/auth/code", { email }); setSent(true);
        })}>{sent ? "Resend sign-in code" : "Send sign-in code"}</Button></div>}
        <label className="field-label narrow">{editor.credential === "password" ? "Current password" : "Current sign-in code"}
          <input className="input" required name="credential" type={editor.credential === "password" ? "password" : "text"} autoComplete={editor.credential === "password" ? "current-password" : "one-time-code"} />
        </label>
      </>}
      <ErrorLine error={action.error} />
      <div className="form-row"><Submit busy={action.busy}>{s3 ? "Test and save S3" : "Switch to R2"}</Submit><Button type="button" onClick={cancel}>Cancel</Button></div>
    </fieldset>
  </form>;
}
