import { useEffect, useState } from "react";
import type { BaseRow } from "../../shared/workspaces";
import { get } from "../api";
import { Combobox } from "../Combobox";
import { Button, Modal, Spinner } from "../ui";
import { ErrorLine } from "./formParts";

interface Page {
  tables: { id: string; name: string }[];
  tableId: string;
  fields: { id: string; name: string }[];
  rows: { id: number; cells: Record<string, string | boolean | number | null> }[];
  next: number | null;
}

export function Reader({ base, close }: { base: BaseRow; close: () => void }) {
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const [table, setTable] = useState("");
  const [history, setHistory] = useState([0]);
  useEffect(() => {
    let live = true;
    setPage(undefined);
    const query = new URLSearchParams({ after: String(history.at(-1)) });
    if (table) query.set("tableId", table);
    const load = async () => {
      try {
        const data = await get<Page>(`/api/bases/${base.id}/reader?${query}`);
        if (live) { setPage(data); setError(""); }
      } catch (e) {
        if (live) { setPage(undefined); setError(String(e)); }
      }
    };
    void load();
    const timer = setInterval(load, 45000);
    return () => { live = false; clearInterval(timer); };
  }, [base.id, table, history]);
  return <Modal title={base.name} onClose={close} width={900}>
    {error ? <ErrorLine error={error} /> : !page ? <Spinner /> : <div className="stack">
      <label>Read-only table<Combobox value={page.tableId} onValueChange={value => { setTable(value); setHistory([0]); }}
        options={page.tables.map(t => ({ value: t.id, label: t.name }))} /></label>
      <div style={{ overflow: "auto", maxHeight: "55vh" }}>
        <table style={{ width: "100%", textAlign: "left", borderSpacing: 12 }}>
          <thead><tr><th>Record</th>{page.fields.map(f => <th key={f.id}>{f.name}</th>)}</tr></thead>
          <tbody>{page.rows.map(row => <tr key={row.id}><th scope="row">{row.id}</th>
            {page.fields.map(f => <td key={f.id}>{String(row.cells[f.id] ?? "")}</td>)}
          </tr>)}</tbody>
        </table>
        {!page.rows.length && <p>No records are available.</p>}
      </div>
      <div className="row"><Button disabled={history.length === 1} onClick={() => setHistory(history.slice(0, -1))}>Previous</Button>
        <Button disabled={page.next === null} onClick={() => setHistory([...history, page.next!])}>Next</Button></div>
    </div>}
  </Modal>;
}
