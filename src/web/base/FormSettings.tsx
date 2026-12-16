import { useRef, useState } from "react";
import { formAppearance, MAX_LOGO_LENGTH } from "../../shared/forms";
import type { FormAppearance, ViewConfig } from "../../shared/types";
import { productName } from "../../shared/product";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Switch } from "@base-ui/react/switch";
import { Button, Modal } from "../ui";

type FormConfig = NonNullable<ViewConfig["form"]>;
type Settings = FormAppearance & Pick<FormConfig, "submitText" | "successText">;

async function resizeLogo(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG or WebP image up to 5 MB.");
  }
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 400 / image.width, 144 / image.height);
    for (const factor of [1, 0.75, 0.5]) {
      canvas.width = Math.max(1, Math.round(image.width * scale * factor));
      canvas.height = Math.max(1, Math.round(image.height * scale * factor));
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/webp", 0.9);
      if (data.length <= MAX_LOGO_LENGTH) return data;
    }
    throw new Error("Choose a smaller logo.");
  } finally {
    image.close();
  }
}

export function FormSettings({ form, onClose, onSave }: {
  form: FormConfig;
  onClose: () => void;
  onSave: (settings: Settings) => void;
}) {
  const [draft, setDraft] = useState<Settings>(() => ({ ...formAppearance(form), submitText: form.submitText, successText: form.successText }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const patch = (change: Settings) => setDraft(prev => ({ ...prev, ...change }));
  const chooseLogo = async (file: File) => {
    setBusy(true);
    setError("");
    try {
      patch({ logo: await resizeLogo(file) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read this image.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Form settings" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={busy} onClick={() => onSave({
        ...formAppearance(draft), submitText: draft.submitText?.trim() || undefined, successText: draft.successText?.trim() || undefined,
      })}>Save changes</Button>
    </>}>
      <div className="fv-settings">
        <fieldset>
          <legend>Question layout</legend>
          <RadioGroup<"classic" | "steps"> className="fv-layouts" aria-label="Question layout" name="layout" value={draft.layout ?? "classic"} onValueChange={layout => patch({ layout })}>
            {(["classic", "steps"] as const).map(layout => (
              <label key={layout} className={draft.layout === layout ? "selected" : ""}>
                <Radio.Root className="choice-radio" value={layout} />
                <span><strong>{layout === "classic" ? "All questions" : "One at a time"}</strong>
                  <span className="small muted">{layout === "classic" ? "Show the entire form on one page." : "Guide people through each question with a progress bar."}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        <fieldset>
          <legend>Branding</legend>
          <label>Company name<input className="input" maxLength={100} placeholder="Optional" value={draft.companyName ?? ""} onChange={e => patch({ companyName: e.target.value })} /></label>
          <div className="row fv-logo-row">
            {draft.logo && <img src={draft.logo} alt="Company logo" />}
            <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void chooseLogo(file);
            }} />
            <Button small icon="upload" disabled={busy} onClick={() => fileInput.current?.click()}>{draft.logo ? "Replace logo" : "Upload logo"}</Button>
            {draft.logo && <Button small variant="ghost" disabled={busy} onClick={() => { patch({ logo: undefined }); setError(""); }}>Remove</Button>}
            <span className="muted small">PNG, JPEG or WebP up to 5 MB</span>
          </div>
          {error && <div role="alert" className="err">{error}</div>}
          <div className="row">
            <label className="row">Accent color<input type="color" value={draft.accent ?? "#c4421a"} onChange={e => patch({ accent: e.target.value })} /></label>
            {draft.accent && <Button small variant="ghost" onClick={() => patch({ accent: undefined })}>Reset</Button>}
          </div>
          <label className="row">Show {productName} branding<Switch.Root className="switch" checked={!draft.hideBranding} onCheckedChange={checked => patch({ hideBranding: !checked })} /></label>
        </fieldset>
        <fieldset>
          <legend>Submission</legend>
          <label>Submit button text<input className="input" value={draft.submitText ?? ""} placeholder="Submit" onChange={e => patch({ submitText: e.target.value })} /></label>
          <label>Confirmation message<textarea className="input textarea" rows={2} value={draft.successText ?? ""} placeholder="Thanks, your response was recorded." onChange={e => patch({ successText: e.target.value })} /></label>
        </fieldset>
      </div>
    </Modal>
  );
}
