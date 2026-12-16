// Expanded record: every field with its full editor, previous / next navigation and record actions.
import { useEffect, useRef, useState } from "react";
import type { Field, LinkValue, Row, View } from "../../shared/types";
import { COMPUTED_TYPES } from "../../shared/types";
import { BaseClient, primaryText, useRecords } from "./client";
import { FieldValueEditor, formatDate } from "./editors";
import { matchMissText, pathMore, rawValue } from "./cells";
import { FieldIcon, Icon, Modal, Spinner } from "../ui";
import { toast, toastError } from "../toast";
import { runButtonField } from "../auto/button";
import { AI_STATE_TEXT } from "../ai/aiCell";
import { matchProblem } from "../../shared/matches";
import RecordPanel from "./RecordPanel";
import { currentUnread, markRead } from "../notifications";

type RecordProps = { client: BaseClient; view: View; rowId: number; onClose: () => void; onNavigate: (id: number) => void; onOpenRecord?: (tableId: string, id: number) => void };
type Edit = { value: unknown; original: unknown; revision?: number; typecast?: boolean };

export default function RecordModal(props: RecordProps) {
  return <RecordEditor key={`${props.view.tableId}:${props.rowId}`} {...props} />;
}

// Show newly created options by name until the server assigns their IDs.
function draftField(field: Field, edit?: Edit): Field {
  if (!edit?.typecast) return field;
  const choices = field.options.choices ?? [];
  const values = Array.isArray(edit.value) ? edit.value : [edit.value];
  const added = values.filter(id => typeof id === "string" && !choices.some(c => c.id === id))
    .map(name => ({ id: name, name, color: "" }));
  return { ...field, options: { ...field.options, choices: [...choices, ...added] } };
}

function RecordEditor({ client, view, rowId, onClose, onNavigate, onOpenRecord }: RecordProps) {
  const tableId = view.tableId;
  useRecords(client, tableId, view.id);
  const cached = client.row(tableId, rowId);
  // Keep this editor mounted while reconnect replaces its cache window.
  const last = useRef<{ tableId: string; row: Row }>();
  useEffect(() => {
    if (cached) last.current = { tableId, row: cached };
  }, [cached, tableId]);
  const row = cached ?? (last.current?.tableId === tableId && last.current.row.id === rowId && client.writable ? last.current.row : undefined);
  const [draft, setDraft] = useState<Record<string, Edit>>({});
  const [saving, setSaving] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [navigating, setNavigating] = useState(false);
  const [generation, setGeneration] = useState(0);
  const dirty = Object.keys(draft).length > 0;
  const busy = saving || uploads > 0 || navigating;
  const reset = () => {
    setDraft({});
    // Reset local input state, including uncontrolled dates.
    setGeneration(n => n + 1);
  };
  const stage = (field: Field, source: Row, value: unknown, typecast?: boolean) => {
    setDraft(current => {
      const previous = current[field.id];
      const original = previous ? previous.original : rawValue(field, source);
      const next = { ...current };
      const normalize = (v: unknown) => field.type === "checkbox" ? !!v : Array.isArray(v) && !v.length ? null : v ?? null;
      if (JSON.stringify(normalize(original)) === JSON.stringify(normalize(value))) delete next[field.id];
      else next[field.id] = { value, original, revision: previous?.revision ?? source.revision, typecast: typecast || previous?.typecast };
      return next;
    });
  };
  const save = async () => {
    if (!row || !client.writable || busy || !dirty) return;
    const edits = Object.values(draft);
    // The server accepts one revision per row. Never advance past the oldest draft.
    const revision = Math.min(...edits.map(edit => edit.revision ?? row.revision ?? 0));
    const cells = Object.fromEntries(Object.entries(draft).map(([id, edit]) => [id, edit.value]));
    setSaving(true);
    try {
      await client.updateCells(tableId, [{ id: rowId, revision, cells }], {
        typecast: edits.some(edit => edit.typecast), label: "Edit record", onSaved: reset,
      });
    } finally {
      setSaving(false);
    }
  };
  const close = () => {
    if (!busy && (!dirty || window.confirm("Discard unsaved changes to this record?"))) onClose();
  };
  useEffect(() => {
    if (!dirty && !uploads) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, uploads]);
  const state = client.viewState(view.id);
  const ids = state?.ids ?? [];
  const grid = state?.grid;
  const idx = grid ? grid.indexOf(rowId) : ids.indexOf(rowId);
  const count = grid ? state?.total ?? ids.length : ids.length;
  // A refresh starts at offset zero. Reload the editor's last window, but only navigate
  // if the new snapshot still contains this exact record in a cached window.
  const lastPosition = useRef<{ id: number; index: number }>();
  useEffect(() => {
    if (idx >= 0) lastPosition.current = { id: rowId, index: idx };
    else if (grid && !grid.signal.aborted && lastPosition.current?.id === rowId && lastPosition.current.index < count) {
      void grid.resolve([lastPosition.current.index]).catch(error => { if (!grid.signal.aborted) toastError(error); });
    }
  }, [idx, grid, rowId, count]);
  const navigate = (index: number) => {
    if (busy || dirty || idx < 0 || index < 0 || index >= count) return;
    if (grid) {
      setNavigating(true);
      void grid.resolve([index]).then(([id]) => onNavigate(id), toastError).finally(() => setNavigating(false));
    }
    else onNavigate(ids[index]);
  };
  useEffect(() => {
    if (!cached) client.ensureRows(tableId, [rowId]);
  }, [cached, client, tableId, rowId]);
  // Opening a record reads its notifications.
  useEffect(() => {
    if (currentUnread() > 0) void markRead({ baseId: client.baseId, tableId, rowId }).catch(() => undefined);
  }, [client, tableId, rowId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const dialogs = document.querySelectorAll(".modal");
      if (t.closest(".modal") !== dialogs[dialogs.length - 1] || t.closest("input, textarea, select, [contenteditable], [role=combobox]") || document.querySelector("[data-combobox-popup], .popover")) return;
      if (e.key === "ArrowDown" || e.key === "j") navigate(idx + 1);
      if (e.key === "ArrowUp" || e.key === "k") navigate(idx - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idx, navigate]);

  const fields = client.orderedFields(view);
  const title = row ? primaryText(client, tableId, row) || "Unnamed record" : "Loading";
  const ctx = { members: client.members, searchLinked: (t: string, q: string) => client.searchRecords(t, q), upload: async (f: File) => {
    setUploads(n => n + 1);
    try { return await client.uploadAttachment(f); }
    finally { setUploads(n => n - 1); }
  }, liveDraft: true };

  return (
    <Modal
      animateEntrance
      animateExit={!dirty && !busy}
      width={1080}
      onClose={close}
      title={
        <div className="row record-head">
          <button className="icon-btn" disabled={busy || dirty || idx <= 0} onClick={() => navigate(idx - 1)} aria-label="Previous record"><Icon name="chevron" className="flip" /></button>
          <button className="icon-btn" disabled={busy || dirty || idx < 0 || idx >= count - 1} onClick={() => navigate(idx + 1)} aria-label="Next record"><Icon name="chevron" /></button>
          <span className="record-context muted small">{client.table(tableId)?.name}{idx >= 0 && count > 0 ? ` · ${(idx + 1).toLocaleString()} of ${count.toLocaleString()}` : ""}</span>
          {/* The visible title is the heading below; this keeps the dialog's name and announces navigation. */}
          <span className="record-title visually-hidden" aria-live="polite">{title}</span>
        </div>
      }
      footer={
        row && (
          <div className="row record-foot">
            <span className="muted small grow">
              Created {formatDate(row.createdAt, true)}{row.createdBy ? ` by ${client.memberName(row.createdBy)}` : ""} · Updated {formatDate(row.updatedAt, true)}
            </span>
            {client.writable && (
              <>
              <button
                disabled={busy || dirty}
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const next = idx < 0 ? undefined : grid ? grid.peek(idx + 1) ?? grid.peek(idx - 1) : ids[idx + 1] ?? ids[idx - 1];
                  client.deleteRows(tableId, [rowId]);
                  toast("Record deleted", "info", { label: "Undo", run: () => client.undo() });
                  if (next !== undefined) onNavigate(next);
                  else onClose();
                }}
              >
                <Icon name="trash" size={14} /> Delete
              </button>
              <button className="btn btn-sm" disabled={busy || !dirty} onClick={reset}>Cancel</button>
              <button className="btn btn-sm btn-primary" disabled={busy || !dirty} onClick={save}>
                {saving ? "Saving..." : "Save"}
              </button>
              </>
            )}
          </div>
        )
      }
    >
      <div className="record-layout">
      <div className="record-main">
      <h2 className="record-hero" aria-hidden="true">{title}</h2>
      {!row ? (
        <div className="center-page"><Spinner /></div>
      ) : (
        <div className="record-fields" key={generation} {...(saving || navigating ? { inert: "" } : {})}>
          {fields.map(f => (
            <div key={`${tableId}:${rowId}:${f.id}`} className="record-field" role="group" aria-label={f.name}>
              <div className="field-label row">
                <FieldIcon type={f.type} size={13} /> {f.name}
                {COMPUTED_TYPES.has(f.type) && f.type !== "button" && <span className="muted small">computed</span>}
                {f.options.ai && <span className="muted small" style={{ marginLeft: 6 }}>AI</span>}
              </div>
              {f.description && <div className="muted small field-help">{f.description}</div>}
              {f.type === "button" ? (
                <div>
                  <button className="btn btn-sm" style={{ background: f.options.color ?? "var(--chip)", color: f.options.color ? "#1d2433" : "var(--ink)" }} disabled={dirty || busy || client.buttonBusy.has(`${f.id}:${rowId}`)} onClick={() => runButtonField(client, f, rowId)}>
                    {client.buttonBusy.has(`${f.id}:${rowId}`) ? "Running..." : f.options.label || "Run"}
                  </button>
                </div>
              ) : f.type === "pathLookup" ? (
                <PathValues client={client} field={f} row={row} onOpen={onOpenRecord} />
              ) : (
                <>
                  <FieldValueEditor
                    field={draftField(f, draft[f.id])}
                    value={draft[f.id] ? draft[f.id].value : rawValue(f, row)}
                    readOnly={!client.writable}
                    compact
                    ctx={ctx}
                    onChange={(v, opts) => stage(f, row, v, opts?.typecast)}
                  />
                  {f.options.match && <MatchValues client={client} field={f} row={row} onOpen={onOpenRecord} />}
                </>
              )}
              {f.options.ai && (
                <div className="row small ai-record-state">
                  {row.ai?.[f.id] && <span className={row.ai[f.id].s === "error" ? "err" : "muted"}>{row.ai[f.id].s === "error" ? row.ai[f.id].e ?? AI_STATE_TEXT.error : AI_STATE_TEXT[row.ai[f.id].s]}</span>}
                  {client.writable && (
                    <button className="link-btn" disabled={dirty || busy} onClick={() => client.aiGenerate(tableId, f.id, { rowIds: [rowId] }).catch(e => toast(String(e.message ?? e), "error"))}>
                      Regenerate
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      </div>
      <aside className="record-side">
        <RecordPanel client={client} tableId={tableId} rowId={rowId} revision={row?.revision} />
      </aside>
      </div>
    </Modal>
  );
}

/** Path lookup results as records to open, each with the chain of links that reaches it. */
function PathValues({ client, field, row, onOpen }: { client: BaseClient; field: Field; row: Row; onOpen?: (tableId: string, id: number) => void }) {
  const [why, setWhy] = useState<{ id: number; text: string } | null>(null);
  const list = (row.cells[field.id] as LinkValue[] | undefined) ?? [];
  const more = pathMore(row, field.id, list);
  const target = field.options.targetTableId!;
  const arrow = field.options.pathDirection === "dependencies" ? " → " : " ← ";
  const explain = async (id: number) => {
    if (why?.id === id) return setWhy(null);
    try {
      const path = await client.explainPath(field.id, row.id, id);
      const same = (fieldId?: string) => {
        const f = fieldId ? client.schema.fields.find(x => x.id === fieldId) : undefined;
        return f && f.type !== "link" ? ` (same ${f.name})` : "";
      };
      const text = path ? path.map((h, i) => (i === 0 ? h.t || "Unnamed record" : `${client.table(h.tableId)?.name ?? ""}: ${h.t || "Unnamed record"}${same(h.fieldId)}`)).join(arrow) : "No chain leads there any more.";
      setWhy({ id, text });
    } catch (e) {
      toastError(e);
    }
  };
  if (!list.length) return <span className="muted">{more ?? "-"}</span>;
  return (
    <div className="path-values">
      {list.map(v => (
        <div key={v.id} className="path-value">
          <button type="button" className="chip chip-btn" style={{ background: "var(--link-chip)" }} disabled={!onOpen} onClick={() => onOpen?.(target, v.id)} title="Open record">
            <span className="chip-text">{v.t || "Unnamed record"}</span>
          </button>
          <button type="button" className="link-btn small" onClick={() => explain(v.id)}>Why</button>
          {why?.id === v.id && <div className="muted small path-why">{why.text}</div>}
        </div>
      ))}
      {more && <div className="muted small">{more === "Incomplete" ? "Incomplete: the search hit its limit. Add target conditions or leave links out to see every record." : more}</div>}
    </div>
  );
}

/** The records of another table holding the same value as a field set to match it. */
function MatchValues({ client, field, row, onOpen }: { client: BaseClient; field: Field; row: Row; onOpen?: (tableId: string, id: number) => void }) {
  const target = client.schema.fields.find(x => x.id === field.options.match?.fieldId);
  if (!target || matchProblem(field, client.schema.fields)) return null;
  const list = row.matches?.[field.id] ?? [];
  if (!list.length) return row.cells[field.id] ? <div className="muted small">{matchMissText(client, target)}</div> : null;
  return (
    <div className="path-values match-values">
      {list.map(v => (
        <button key={v.id} type="button" className="chip chip-btn" style={{ background: "var(--link-chip)" }} disabled={!onOpen} onClick={() => onOpen?.(target.tableId, v.id)} title="Open record">
          <span className="chip-text">{v.t || "Unnamed record"}</span>
        </button>
      ))}
    </div>
  );
}
