// Form builder: pick fields, edit labels and texts, preview the form and manage its public link.
import { useEffect, useMemo, useState } from "react";
import type { Field, FormFieldConfig, FormItem, FormTextBlock, View, ViewConfig } from "../../shared/types";
import { COMPUTED_TYPES } from "../../shared/types";
import { del, post } from "../api";
import { toast, toastError } from "../toast";
import { Switch } from "@base-ui/react/switch";
import { Button, Checkbox, confirmDialog, copyText, DialogPresence, Icon, Modal, Spinner } from "../ui";
import { formDefinition } from "../../shared/forms";
import { FormResponse } from "../pages/PublicForm";
import { FormSettings } from "./FormSettings";
import { type BaseClient, useBase } from "./client";
import { type EditorContext, FieldValueEditor } from "./editors";
import "./views.css";

type FormConfig = NonNullable<ViewConfig["form"]>;

/** Text input that keeps its own draft while focused so remote echoes never clobber typing. */
function DraftInput({ value, onChange, multiline, className, ...rest }: {
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);
  const props = {
    ...rest,
    className,
    value: draft,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setDraft(e.target.value);
      onChange(e.target.value);
    },
  };
  return multiline ? <textarea rows={Math.min(8, Math.max(2, draft.split("\n").length))} {...props} /> : <input {...props} />;
}

export default function FormView({ client, view: viewProp }: { client: BaseClient; view: View }) {
  useBase(client);
  const view = client.view(viewProp.id) ?? viewProp;
  const ro = !client.canEditSchema;
  const form: FormConfig = view.config.form ?? {};
  const [preview, setPreview] = useState<Record<string, unknown>>({});
  const [shareBusy, setShareBusy] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "preview" | "share" | null>(null);
  const close = () => setDialog(null);

  const available = client.orderedFields(view).filter(f => !COMPUTED_TYPES.has(f.type) && f.type !== "user");
  const byId = new Map(available.map(f => [f.id, f]));
  const keep = (item: FormItem) => item.kind === "text" || byId.has(item.fieldId);
  const items = (form.fields ?? []).filter(keep);
  const questions = items.filter(item => item.kind !== "text");
  const included = new Set(questions.map(ff => ff.fieldId));

  const definition = formDefinition(view, questions.map(ff => ({ ff, f: byId.get(ff.fieldId)! })));
  const ctx = useMemo<EditorContext>(() => ({
    members: client.members, noPreview: true, noCreate: true,
    searchLinked: (t, q) => client.searchRecords(t, q),
    // Preview attachments stay local, even for forms that already have a public link.
    upload: async file => ({ id: crypto.randomUUID(), key: "", type: file.type, size: file.size, name: file.name }),
  }), [client]);

  const save = (patch: Partial<FormConfig>, delay = 400) => {
    const current = client.view(view.id)?.config.form ?? {};
    const fields = (patch.fields ?? current.fields ?? []).filter(keep);
    client.updateViewConfig(view.id, { form: { ...current, ...patch, fields } }, delay);
  };
  const setItems = (next: FormItem[]) => save({ fields: next }, 0);
  const patchText = (id: string, patch: Partial<Pick<FormTextBlock, "heading" | "body">>) =>
    save({ fields: items.map(item => item.kind === "text" && item.id === id ? { ...item, ...patch } : item) });
  const patchItem = (fieldId: string, patch: Partial<FormFieldConfig>, delay = 400) =>
    save({ fields: items.map(ff => (ff.kind !== "text" && ff.fieldId === fieldId ? { ...ff, ...patch } : ff)) }, delay);
  const toggle = (f: Field) => setItems(included.has(f.id) ? items.filter(ff => ff.fieldId !== f.id) : [...items, { fieldId: f.id }]);
  const move = (i: number, d: number) => {
    const next = [...items];
    const [it] = next.splice(i, 1);
    next.splice(i + d, 0, it!);
    setItems(next);
  };

  const itemTools = (i: number, name: string) => <>
    <button className="icon-btn" disabled={ro || i === 0} onClick={() => move(i, -1)} aria-label="Move up">
      <Icon name="chevron" size={15} className="fv-up" />
    </button>
    <button className="icon-btn" disabled={ro || i === items.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
      <Icon name="chevron" size={15} />
    </button>
    <button className="icon-btn" disabled={ro} onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label={`Remove ${name}`}>
      <Icon name="x" size={15} />
    </button>
  </>;

  const shareUrl = form.shareId ? `${location.origin}/form/${form.shareId}` : "";
  const createLink = async () => {
    setShareBusy(true);
    try {
      const res = await post<{ shareId: string; url: string }>(`/api/bases/${client.baseId}/forms`, { viewId: view.id });
      // Keep the id locally too so a pending debounced save cannot drop it.
      if (res.shareId) save({ shareId: res.shareId }, 0);
    } catch (e) {
      toastError(e);
    } finally {
      setShareBusy(false);
    }
  };
  const disableLink = async () => {
    if (!form.shareId || !confirmDialog("Disable this link? People who have it will no longer be able to submit the form.")) return;
    setShareBusy(true);
    try {
      await del(`/api/bases/${client.baseId}/forms/${form.shareId}`);
      save({ shareId: undefined }, 0);
    } catch (e) {
      toastError(e);
    } finally {
      setShareBusy(false);
    }
  };

  return (
    <div className="fv">
      <aside className="fv-side">
        <div className="fv-side-head">
          <h3>Fields</h3>
          <div className="row">
            <Button small variant="ghost" disabled={ro || included.size === available.length} onClick={() => setItems([...items, ...available.filter(f => !included.has(f.id)).map(f => ({ fieldId: f.id }))])}>
              Add all
            </Button>
            <Button small variant="ghost" disabled={ro || !included.size} onClick={() => setItems(items.filter(item => item.kind === "text"))}>
              Clear
            </Button>
          </div>
        </div>
        <div className="fv-side-list">
          {available.map(f => (
            <label key={f.id} className={"fv-side-item" + (included.has(f.id) ? " on" : "")}>
              <Icon name={f.type} size={14} />
              <span className="grow fv-ellipsis">{f.name}</span>
              <Switch.Root className="switch" checked={included.has(f.id)} disabled={ro} onCheckedChange={() => toggle(f)} aria-label={`Include ${f.name}`} />
            </label>
          ))}
          {!available.length && <div className="muted small">This table has no fields that can be filled in.</div>}
        </div>
        <p className="muted small fv-side-note">Computed and user fields cannot be filled in by a form.</p>
      </aside>

      <div className="fv-main">
        <div className="fv-wrap">
          <div className="row fv-toolbar">
            <span className="muted small grow">{definition.layout === "steps" ? "One question at a time" : "All questions"}</span>
            <Button small icon="settings" disabled={ro} onClick={() => setDialog("settings")}>Form settings</Button>
            <Button small icon="eye" onClick={() => setDialog("preview")}>Preview</Button>
            <Button small icon="link" variant="primary" onClick={() => setDialog("share")}>Share</Button>
          </div>
          <DialogPresence>{dialog === "settings" && !ro && <FormSettings form={form} onClose={close} onSave={patch => { save(patch, 0); close(); }} />}</DialogPresence>
          <DialogPresence>{dialog === "preview" && <Modal title="Form preview" onClose={close} width={680}>
            <div className="fv-response">
              <div className="muted small">Preview only. Answers and files will not be saved.</div>
              <FormResponse form={definition} context={() => ctx} />
            </div>
          </Modal>}</DialogPresence>
          <DialogPresence>{dialog === "share" && <Modal title="Share form" onClose={close}>
          <section className="fv-share">
            <div className="fv-share-head">
              <Icon name="link" />
              <div className="grow">
                <div className="fv-share-title">Public link</div>
                <div className="muted small">{client.info.restricted ? "Public links are paused while this base is restricted." : form.shareId ? "Anyone with this link can submit a response." : "Create a link so anyone can fill in this form, no account needed."}</div>
              </div>
              {shareBusy && <Spinner size={14} />}
            </div>
            {form.shareId ? (
              <div className="fv-share-row">
                <input className="input fv-share-url" readOnly value={shareUrl} onFocus={e => e.currentTarget.select()} aria-label="Form link" />
                <div className="row fv-share-actions">
                  <Button small icon="copy" onClick={() => { copyText(shareUrl); toast("Link copied"); }}>Copy</Button>
                  <Button small icon="expand" onClick={() => window.open(shareUrl, "_blank", "noopener")}>Open</Button>
                  <Button small variant="danger" disabled={ro || shareBusy} onClick={disableLink}>Disable link</Button>
                </div>
              </div>
            ) : (
              <Button variant="primary" icon="link" disabled={ro || shareBusy || client.info.restricted} onClick={createLink}>Create share link</Button>
            )}
          </section>
          </Modal>}</DialogPresence>

          <section className="card fv-card">
            <div className="fv-accent" style={{ backgroundColor: definition.accent }} />
            {(definition.logo || definition.companyName) && <div className="pf-brand">
              {definition.logo && <img src={definition.logo} alt="Company logo" />}
              {definition.companyName}
            </div>}
            <div className="fv-card-head">
              <DraftInput className="fv-title" value={form.title ?? view.name} placeholder="Form title" disabled={ro} aria-label="Form title" onChange={v => save({ title: v || undefined })} />
              <DraftInput className="fv-desc" multiline value={form.description ?? ""} placeholder="Add a description (optional)" disabled={ro} aria-label="Form description" onChange={v => save({ description: v })} />
            </div>

            {items.length === 0 && (
              <div className="fv-empty">
                <Icon name="form" size={22} />
                <div>Add fields from the list to build your form.</div>
              </div>
            )}

            {items.map((ff, i) => {
              if (ff.kind === "text") return (
                <div key={ff.id} className="fv-field fv-text-block">
                  <div className="fv-field-head">
                    <Icon name="text" size={14} className="muted" />
                    <DraftInput className="fv-label" value={ff.heading} placeholder="Section heading" disabled={ro} aria-label="Text block heading" onChange={heading => patchText(ff.id, { heading })} />
                    <div className="fv-field-tools">{itemTools(i, "text block")}</div>
                  </div>
                  <DraftInput className="fv-help" multiline value={ff.body} placeholder="Add instructions or context for the next questions" disabled={ro} aria-label="Text block body" onChange={body => patchText(ff.id, { body })} />
                </div>
              );
              const f = byId.get(ff.fieldId)!;
              return (
                <div key={ff.fieldId} className="fv-field">
                  <div className="fv-field-head">
                    <Icon name={f.type} size={14} className="muted" />
                    <DraftInput className="fv-label" value={ff.label ?? ""} placeholder={f.name} disabled={ro} aria-label={`Label for ${f.name}`} onChange={v => patchItem(f.id, { label: v || undefined })} />
                    {ff.required && <span className="fv-req" aria-hidden="true">*</span>}
                    <div className="fv-field-tools">
                      <label className="fv-required">
                        <Checkbox checked={!!ff.required} disabled={ro} onCheckedChange={checked => patchItem(f.id, { required: checked || undefined }, 0)} />
                        Required
                      </label>
                      {itemTools(i, f.name)}
                    </div>
                  </div>
                  <DraftInput className="fv-help" value={ff.help ?? ""} placeholder={f.description || "Help text (optional)"} disabled={ro} aria-label={`Help text for ${f.name}`} onChange={v => patchItem(f.id, { help: v || undefined })} />
                  <div className="fv-preview">
                    <FieldValueEditor compact field={f} value={preview[f.id] ?? null} ctx={ctx} onChange={v => setPreview(p => ({ ...p, [f.id]: v }))} />
                  </div>
                </div>
              );
            })}
            {!ro && <div className="fv-add-text">
              <Button small icon="text" onClick={() => setItems([...items, { kind: "text", id: crypto.randomUUID(), heading: "", body: "" }])}>Add text block</Button>
            </div>}
          </section>
          <p className="muted small fv-note">Values entered in this preview are not saved.</p>
        </div>
      </div>
    </div>
  );
}
