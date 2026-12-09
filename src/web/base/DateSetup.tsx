import { Combobox } from "../Combobox";
// Setup screen for calendar and timeline views that have no usable date field yet.
import { useState } from "react";
import type { Field, View } from "../../shared/types";
import { isDateField } from "../../shared/types";
import { toastError } from "../toast";
import { Button, Icon } from "../ui";
import type { BaseClient } from "./client";

export const dateFields = (client: BaseClient, tableId: string): Field[] => client.fields(tableId).filter(isDateField);

export function DateSetup({ client, view, icon, title, text, need }: { client: BaseClient; view: View; icon: string; title: string; text: string; need: string }) {
  const options = dateFields(client, view.tableId);
  const [busy, setBusy] = useState(false);
  const stale = !!view.config.dateFieldId;
  const create = async () => {
    setBusy(true);
    try {
      const res = await client.schemaOp({ op: "createField", tableId: view.tableId, field: { name: "Date", type: "date" } });
      if (res.id) client.updateViewConfig(view.id, { dateFieldId: res.id });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kb-setup">
      <div className="kb-setup-card card">
        <div className="kb-setup-icon"><Icon name={icon} size={22} /></div>
        <h3>{title}</h3>
        {stale && <p className="muted">The date field was removed or changed; pick another.</p>}
        {options.length ? (
          <>
            <p className="muted">{text}</p>
            <Combobox className="input" value="" disabled={!client.writable} onValueChange={value => value && client.updateViewConfig(view.id, { dateFieldId: value })} options={[{ value: "", label: "Select a date field..." }, ...(options.map(f => ({ value: f.id, label: String((f.name) ?? "") })) ?? [])]} />
          </>
        ) : (
          <>
            <p className="muted">This table has no date field yet. {need}</p>
            {client.writable ? (
              <>
                <Button variant="primary" icon="plus" disabled={busy} onClick={create}>Add a Date field</Button>
                <p className="muted small">Adds an empty Date field to this table and uses it for this view. Fill in dates in any view to see records here.</p>
              </>
            ) : (
              <p className="muted small">Ask an editor of this base to add a date field.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
