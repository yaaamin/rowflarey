import { useEffect, useRef, useState } from "react";
import type { View } from "../../shared/types";
import { cardFields, RecordCard } from "./cards";
import { type BaseClient, useRecords } from "./client";
import "./views.css";
import styles from "./RecordList.module.css";

const PAGE = 20;

/** A bounded, flat alternative to the canvas. Positions use the query's record order, not group headers. */
export function RecordList({ client, view, onOpen }: { client: BaseClient; view: View; onOpen: (id: number) => void }) {
  useRecords(client, view.tableId, view.id);
  const state = client.viewState(view.id);
  const grid = state?.grid;
  const total = state?.total ?? state?.ids.length ?? 0;
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const start = Math.min(offset, Math.max(0, Math.floor((total - 1) / PAGE) * PAGE));
  const end = Math.min(start + PAGE, total);
  useEffect(() => {
    if (!grid || grid.signal.aborted || start === end) return;
    let active = true;
    setError("");
    const indices = Array.from({ length: end - start }, (_, i) => start + i);
    grid.setViewport(indices);
    void grid.resolve(indices).then(ids => {
      if (active) client.ensureRows(view.tableId, ids);
    }).catch(e => { if (active && !grid.signal.aborted) setError(String(e.message ?? e)); });
    return () => { active = false; };
  }, [client, grid, start, end, view.tableId]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [start]);

  if (state?.error || error) return <div className="empty" role="alert">{state?.error || error}
    <button className="btn" onClick={() => { setError(""); void client.queryView(view.id); }}>Retry</button>
  </div>;
  if (!grid || state?.loading) return <p className="empty" role="status">Loading records...</p>;
  // The toolbar owns the empty message and recovery actions for both grid layouts.
  if (!total) return null;
  const fields = cardFields(client, view);
  return <>
    <nav className={styles.pages} aria-label="Record pages">
      <button className="btn" disabled={!start} onClick={() => setOffset(start - PAGE)}>Previous</button>
      <span aria-live="polite">{start + 1} to {end}{!state?.countPending && ` of ${total}`}</span>
      <button className="btn" disabled={end >= total} onClick={() => setOffset(end)}>Next</button>
    </nav>
    <div ref={list} className={styles.list}>
      {Array.from({ length: end - start }, (_, i) => {
        const id = grid.peek(start + i);
        return id === undefined ? null : <RecordCard key={id} client={client} tableId={view.tableId} id={id} fields={fields} onOpen={onOpen} />;
      })}
    </div>
  </>;
}
