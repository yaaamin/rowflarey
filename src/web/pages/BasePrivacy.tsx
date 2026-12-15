import { useEffect, useState } from "react";
import type { Member } from "../../shared/types";
import type { BaseRow } from "../../shared/workspaces";
import { api, get } from "../api";
import { Button, Modal, Spinner } from "../ui";
import { ErrorLine, Submit, useAction } from "./formParts";

interface Access { enterprise?: boolean; restricted: boolean; members: Member[]; userIds: string[] }

export function BasePrivacy({ base, close, saved }: { base: BaseRow; close: () => void; saved: (restricted: boolean) => void }) {
  const path = `/api/bases/${base.id}/access`;
  const [settings, setSettings] = useState<Access>();
  const [error, setError] = useState("");
  const action = useAction();
  useEffect(() => {
    let live = true;
    get<Access>(path).then(result => { if (live) setSettings(result); }).catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [path]);
  return <Modal title="Base access" onClose={close} width={480}>
    {error ? <ErrorLine error={error} /> : !settings ? <Spinner /> : <form className="stack" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        const { restricted, userIds } = settings;
        await api("PUT", path, { restricted, userIds: restricted ? userIds : [] });
        saved(restricted || !!settings.enterprise);
        close();
      });
    }}>
      <strong>{base.name}</strong>
      <label><input type="checkbox" checked={settings.restricted} onChange={e => setSettings({ ...settings, restricted: e.target.checked })} /> Restrict this base</label>
      {settings.enterprise ? <p>The data policy remains active. This allowlist can further restrict readers. It cannot grant full access.</p> : <p>Workspace owners always have access. Other selected members keep their workspace role. Restricting a base pauses public views, forms and incoming webhooks. Removing the restriction reactivates existing links.</p>}
      {settings.restricted && <fieldset className="stack"><legend>Allowed members</legend>
        {settings.members.filter(m => m.role !== "owner").map(m => <label key={m.id}>
          <input type="checkbox" checked={settings.userIds.includes(m.id)} onChange={e => setSettings({ ...settings,
            userIds: e.target.checked ? [...settings.userIds, m.id] : settings.userIds.filter(id => id !== m.id),
          })} /> {m.name} · {m.email} · {m.role}
        </label>)}
      </fieldset>}
      <ErrorLine error={action.error} />
      <div className="row"><Button onClick={close}>Cancel</Button><Submit busy={action.busy}>Save access</Submit></div>
    </form>}
  </Modal>;
}
