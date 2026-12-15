import { useEffect, useMemo, useRef, useState } from "react";
import { get, post, uploadFile } from "../api";
import { FieldValueEditor, type EditorContext } from "../base/editors";
import { productName } from "../../shared/product";
import { Button, Icon, Logo, Spinner } from "../ui";
import type { FormTextBlock, LinkValue } from "../../shared/types";
import type { formDefinition } from "../../shared/forms";
import { GuidedChoices } from "./GuidedChoices";
import "./pages.css";

type FormDef = ReturnType<typeof formDefinition>;
type PublishedForm = FormDef & { linkOptions: Record<string, LinkValue[]> };
const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

export default function PublicForm({ shareId }: { shareId: string }) {
  return <PublishedResponse key={shareId} shareId={shareId} />;
}

function PublishedResponse({ shareId }: { shareId: string }) {
  const [form, setForm] = useState<PublishedForm | null>(null);
  const [loadError, setLoadError] = useState("");
  const url = `/api/forms/${encodeURIComponent(shareId)}`;
  useEffect(() => {
    let active = true;
    get<PublishedForm>(url)
      .then(f => { if (active) setForm(f); })
      .catch(e => { if (active) setLoadError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [url]);

  useEffect(() => {
    if (!form) return;
    const previous = document.title;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const oldIcon = icon?.href;
    const oldType = icon?.type;
    document.title = form.hideBranding ? [form.title, form.companyName].filter(Boolean).join(" - ") || "Form"
      : form.title ? `${form.title} | ${productName}` : `${productName} form`;
    if (icon && (form.hideBranding || form.logo)) {
      icon.removeAttribute("type");
      icon.href = form.logo || "data:,";
    }
    return () => {
      document.title = previous;
      if (icon && oldIcon) {
        icon.href = oldIcon;
        icon.type = oldType ?? "";
      }
    };
  }, [form]);

  const contexts = useMemo(() => {
    const out: Record<string, EditorContext> = {};
    for (const f of form?.fields ?? []) {
      out[f.id] = {
        noPreview: true, noCreate: true, members: [],
        upload: file => uploadFile(`${url}/attachments`, file),
        searchLinked: async (_t, q) => q.trim()
          ? get<LinkValue[]>(`${url}/links/${encodeURIComponent(f.id)}?q=${encodeURIComponent(q.trim())}`)
          : form?.linkOptions[f.id] ?? [],
      };
    }
    return out;
  }, [form, url]);

  return (
    <main className="pf-page">
      {form ? <FormResponse form={form} context={id => contexts[id]!} onSubmit={async cells => { await post(url, { cells }); }} /> : (
        <div className="card pf-card"><div className="pf-done">
          {loadError ? <><h1>Form unavailable</h1><p>{loadError}</p></> : <Spinner size={24} />}
        </div></div>
      )}
    </main>
  );
}

// Pick a readable button label even when a company uses a light accent.
function buttonInk(hex: string) {
  const linear = (start: number) => {
    const c = parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5) > 0.179 ? "#000" : "#fff";
}

export function FormResponse({ form, context, onSubmit }: {
  form: FormDef;
  context: (id: string) => EditorContext;
  onSubmit?: (cells: Record<string, unknown>) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const valuesRef = useRef(values);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const blocked = busy || uploads > 0;
  const editorContext = (id: string): EditorContext => {
    const ctx = context(id);
    const upload = ctx.upload;
    if (!upload) return ctx;
    return { ...ctx, upload: async file => {
      setUploads(n => n + 1);
      try {
        return await upload(file);
      } finally {
        setUploads(n => n - 1);
      }
    } };
  };
  const [done, setDone] = useState(false);
  const [step, setStep] = useState(0);
  const [leaving, setLeaving] = useState<number | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) card.current?.querySelector<HTMLElement>(".pf-success")?.focus();
  }, [done]);
  const fields = form.fields.filter(f => f.type !== "user");
  const pages: (FormDef["fields"][number] | FormTextBlock)[] = [...form.fields];
  for (const block of form.blocks ?? []) pages.splice(block.position, 0, block);
  const items = pages.filter(item => "kind" in item || item.type !== "user");
  const steps = form.layout === "steps" && fields.length > 0;
  const index = Math.min(step, Math.max(0, items.length - 1));
  const active = items[index];
  const previous = steps && leaving !== null && leaving !== index ? items[leaving] : undefined;
  const visible = steps && active ? (previous ? [active, previous] : [active]) : items;
  const last = !steps || index === items.length - 1;

  const autoNext = useRef<number | undefined>(undefined);
  const cancelAutoNext = () => {
    window.clearTimeout(autoNext.current);
    autoNext.current = undefined;
  };
  useEffect(() => cancelAutoNext, [step, done]);

  const setAnswer = (id: string, value: unknown) => {
    valuesRef.current = { ...valuesRef.current, [id]: value };
    setValues(valuesRef.current);
    if (!isEmpty(value)) setErrors(e => e[id] ? { ...e, [id]: "" } : e);
  };

  const goTo = (next: number) => {
    cancelAutoNext();
    setApiError("");
    // Keep the old question mounted for every real step change, regardless of input device.
    setLeaving(steps && !done && next !== index ? index : null);
    setStep(next);
    requestAnimationFrame(() => {
      const group = card.current?.querySelector<HTMLElement>(".pf-field:not([inert])");
      const control = group?.querySelector<HTMLElement>('input:not([type="file"]), textarea, button');
      const focus = group?.classList.contains("pf-text") ? card.current?.querySelector<HTMLElement>(".pf-actions .btn-primary") : control;
      (focus ?? group)?.focus({ preventScroll: true });
      (group?.closest(".pf-stage") ?? group)?.scrollIntoView({ block: "nearest" });
    });
  };

  const advance = async () => {
    cancelAutoNext();
    if (blocked || done || !fields.length) return;
    const current = valuesRef.current;
    const missing: Record<string, string> = {};
    for (const f of fields) {
      if ((last || f === active) && f.required && isEmpty(current[f.id])) missing[f.id] = "This field is required";
    }
    setErrors(missing);
    setApiError("");
    const first = items.findIndex(item => !("kind" in item) && missing[item.id]);
    if (first !== -1) {
      if (steps) goTo(first);
      else card.current?.querySelectorAll(".pf-field")[first]?.scrollIntoView({ block: "center" });
      return;
    }
    if (!last) return goTo(index + 1);
    const cells: Record<string, unknown> = {};
    for (const f of fields) if (!isEmpty(current[f.id])) cells[f.id] = current[f.id];
    setBusy(true);
    try {
      await onSubmit?.(cells);
      setDone(true);
      card.current?.scrollIntoView({ block: "start" });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!steps || index !== 0 || done || document.activeElement !== document.body) return;
    const first = card.current?.querySelector<HTMLElement>(".pf-field:not([inert]) .pf-choice, .pf-field:not([inert]) > .input, .pf-actions .btn-primary");
    if (window.matchMedia("(pointer: fine)").matches) first?.focus({ preventScroll: true });
  }, [steps, index, done]);

  const swipe = useRef<{ x: number; y: number } | null>(null);
  const startSwipe = (event: React.TouchEvent<HTMLDivElement>) => {
    swipe.current = null;
    if (!steps || done || blocked || event.touches.length !== 1 || !(event.target instanceof Element)) return;
    if (!event.currentTarget.contains(event.target) || event.target.closest("input,textarea,button,a,label,[inert]")) return;
    // Leave scrolling to the browser whenever the page or preview overflows.
    const modal = event.currentTarget.closest(".modal-body");
    const scroller = modal ?? document.scrollingElement;
    if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) return;
    swipe.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  };
  const endSwipe = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start || blocked || !event.changedTouches.length) return;
    const touch = event.changedTouches[0];
    const dy = touch.clientY - start.y;
    if (Math.abs(dy) < 64 || Math.abs(dy) < 2 * Math.abs(touch.clientX - start.x)) return;
    if (dy < 0 ? last : index === 0) return;
    if (document.activeElement instanceof HTMLElement && card.current?.contains(document.activeElement)) document.activeElement.blur();
    if (dy > 0) goTo(index - 1);
    else void advance();
  };

  const handleKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!steps || done || blocked || event.nativeEvent.isComposing || event.repeat || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    if (!event.ctrlKey && !event.metaKey && target.closest(".pf-actions, .pf-nav")) {
      if (event.key === "ArrowUp" && index > 0) { event.preventDefault(); goTo(index - 1); return; }
      if (event.key === "ArrowDown" && !last) { event.preventDefault(); void advance(); return; }
    }
    if (event.key !== "Enter") return;
    const submitShortcut = last && (event.ctrlKey || event.metaKey);
    if (!submitShortcut && (last || target.closest("button") || event.ctrlKey || event.metaKey)) return;
    if (!submitShortcut && target instanceof HTMLInputElement && !["text", "email", "url", "tel"].includes(target.type)) return;
    event.preventDefault();
    event.stopPropagation();
    // Text editors commit their local draft on blur. Read the ref after that commit.
    target.blur();
    void advance();
  };
  const showEnter = active && ("kind" in active || ["text", "longText", "email", "url", "phone", "number"].includes(active.type));
  const reset = () => {
    valuesRef.current = {};
    setValues({});
    setErrors({});
    setDone(false);
    goTo(0);
  };

  return (
    <>
      <div ref={card} className={`card pf-card${steps ? " pf-steps" : ""}`} onKeyDownCapture={handleKeys}
        onPointerDownCapture={cancelAutoNext} onTouchStart={startSwipe} onTouchEnd={endSwipe} onTouchCancel={() => { swipe.current = null; }}
        style={form.accent ? {
        "--accent": form.accent, "--pf-ink": buttonInk(form.accent),
      } as React.CSSProperties : undefined}>
        {steps ? <div className="pf-track" role="progressbar" aria-label="Form progress" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done ? items.length : index}>
          <div style={{ transform: `scaleX(${done ? 1 : index / items.length})` }} />
        </div> : <div className="pf-band" />}
        {(form.logo || form.companyName) && <div className="pf-brand">
          {form.logo && <img src={form.logo} alt={form.companyName ? "" : "Company logo"} />}
          {form.companyName}
        </div>}
        {done ? (
          <div className="pf-done pf-success" role="status" tabIndex={-1}>
            <span className="pf-check"><Icon name="check" size={26} /></span>
            <h1 style={{ fontSize: 20 }}>{form.title}</h1>
            <p>{form.successText}</p>
            <Button onClick={reset}>Submit another response</Button>
          </div>
        ) : <>
          <div className="pf-head">
            <h1>{form.title}</h1>
            {form.description && (!steps || index === 0) && <p className="pf-desc">{form.description}</p>}
          </div>
          <div className="pf-body">
            {steps && <div className="pf-progress">
              <span aria-live="polite">{form.blocks?.length ? "Step" : "Question"} {index + 1} of {items.length}</span>
              <Icon name="chevron" size={14} />
            </div>}
            {!fields.length && <p className="muted">This form has no fields yet.</p>}
            <div className={steps ? "pf-stage" : "pf-list"} data-direction={previous && leaving !== null ? (leaving < index ? "next" : "back") : undefined}>
            {visible.map(f => {
              const motion = f === previous ? {
                inert: "", "aria-hidden": true, onTransitionEnd: (event: React.TransitionEvent) => {
                  if (event.target === event.currentTarget && event.propertyName === "opacity") setLeaving(null);
                },
              } : {};
              if ("kind" in f) return (
                <section key={`block-${f.id}`} className="pf-field pf-text" tabIndex={-1} {...motion}>
                  {f.heading && <h2>{f.heading}</h2>}
                  {f.body && <p>{f.body}</p>}
                </section>
              );
              return (
              <div key={f.id} id={`pf-${f.id}`} className={"pf-field" + (errors[f.id] ? " invalid" : "")} role="group" tabIndex={-1} {...motion}
                aria-labelledby={`pf-${f.id}-label`} aria-invalid={!!errors[f.id]} aria-describedby={[f.help && `pf-${f.id}-help`, errors[f.id] && `pf-${f.id}-error`].filter(Boolean).join(" ") || undefined}>
                <div className="pf-label" id={`pf-${f.id}-label`}>
                  {f.name}{f.required && <span className="pf-req" aria-label="required">*</span>}
                </div>
                {f.help && <div className="pf-help" id={`pf-${f.id}-help`}>{f.help}</div>}
                {steps && (f.type === "singleSelect" || f.type === "multiSelect") && f.options.choices?.length && f.options.choices.length <= 12 ? (
                  <GuidedChoices choices={f.options.choices} multi={f.type === "multiSelect"} value={values[f.id]}
                    onPick={(value, pointer) => {
                      cancelAutoNext();
                      setAnswer(f.id, value);
                      if (f.type !== "singleSelect" || !value || last || blocked) return;
                      if (!pointer) void advance();
                      else autoNext.current = window.setTimeout(() => void advance(), 200);
                    }} />
                ) : <FieldValueEditor compact field={{ ...f, tableId: "", ord: "" }} value={values[f.id]} ctx={editorContext(f.id)}
                  onChange={(v, opts) => { if (!opts?.typecast) setAnswer(f.id, v); }} />}
                {steps && f.type === "longText" && !last && <span className="pf-key-hint">Shift + Enter for a new line</span>}
                {errors[f.id] && <div id={`pf-${f.id}-error`} className="err" role="alert">{errors[f.id]}</div>}
              </div>
              );
            })}
            </div>
            <div className="pf-actions">
              {apiError && <div className="page-err" role="alert">{apiError}</div>}
              <div className="row">
                <button type="button" className="btn btn-primary grow" disabled={blocked || !fields.length} onClick={() => void advance()}>
                  {busy && <Spinner size={14} />} {last ? form.submitText || "Submit" : active && "kind" in active ? "Continue" : "Next"}
                </button>
                {steps && (last || showEnter) && <span className="pf-key-hint">Press <kbd>{last ? (/Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd + " : "Ctrl + ") : ""}Enter</kbd></span>}
              </div>
            </div>
          </div>
          {steps && items.length > 1 && <nav className="pf-nav" aria-label="Form navigation">
            <Button disabled={blocked || index === 0} aria-label="Back" title="Previous step" onClick={() => goTo(index - 1)}>
              <Icon name="chevron" size={18} /><span>Back</span>
            </Button>
            <Button disabled={blocked || last} aria-label="Next step" title="Next step" onClick={() => void advance()}>
              <Icon name="chevron" size={18} />
            </Button>
          </nav>}
        </>}
      </div>
      {!form.hideBranding && <a className="pf-foot" href="/" target="_blank" rel="noreferrer">
        <Logo size={14} /> Powered by {productName}
      </a>}
    </>
  );
}
