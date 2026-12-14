import { useEffect, useState } from "react";
import { del, get } from "../api";
import { Button, Spinner } from "../ui";
import { ErrorLine, useAction } from "./formParts";

type Session = { id: string; current: boolean; expiresAt: number };

export function Sessions() {
  const [sessions, setSessions] = useState<Session[]>();
  const [error, setError] = useState("");
  const action = useAction();
  useEffect(() => {
    get<Session[]>("/api/sessions").then(setSessions).catch(e => setError(String(e)));
  }, []);
  return <section className="card section">
    <h2>Active sessions</h2>
    <p className="section-desc">Revoke a browser session to end its access and temporary grants. API tokens are managed separately.</p>
    <ErrorLine error={error || action.error} />
    {!sessions && !error && <Spinner />}
    {sessions?.map(session => <div className="list-row" key={session.id}>
      <div className="grow">
        <div className="list-title">{session.current ? "This session" : `Session ${session.id.slice(0, 8)}`}</div>
        <div className="list-sub">Expires {new Date(session.expiresAt).toLocaleString()}</div>
      </div>
      <Button small disabled={action.busy} onClick={() => void action.run(async () => {
        await del(`/api/sessions/${encodeURIComponent(session.id)}`);
        if (session.current) window.location.replace("/login");
        else setSessions(rows => rows?.filter(row => row.id !== session.id));
      })}>{session.current ? "Log out" : "Revoke"}</Button>
    </div>)}
  </section>;
}
