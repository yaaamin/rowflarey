import type { Field, FormAppearance, FormFieldConfig, FormTextBlock, View } from "./types";

// Logos travel with the view schema. Only allow small, embedded raster images.
export const MAX_LOGO_LENGTH = 24 * 1024;

export function formAppearance(form: FormAppearance = {}): FormAppearance {
  const { logo, accent, companyName } = form;
  return {
    layout: form.layout === "steps" ? "steps" : "classic",
    hideBranding: form.hideBranding === true,
    companyName: typeof companyName === "string" ? companyName.trim().slice(0, 100) : undefined,
    logo: typeof logo === "string" && logo.length <= MAX_LOGO_LENGTH && /^data:image\/(webp|png);base64,[a-zA-Z0-9+/]+=*$/.test(logo) ? logo : undefined,
    accent: typeof accent === "string" && /^#[0-9a-f]{6}$/i.test(accent) ? accent : undefined,
  };
}

// The builder preview and public endpoint expose the same subset of view settings.
export function formDefinition(view: View, items: { ff: FormFieldConfig; f: Field }[]) {
  const form = view.config.form ?? {};
  // Keep the public fields array limited to answerable questions.
  const questionIds = new Set(items.map(({ f }) => f.id));
  const blocks: (FormTextBlock & { position: number })[] = [];
  let position = 0;
  for (const item of form.fields ?? []) {
    if (item.kind !== "text") {
      if (questionIds.has(item.fieldId)) position++;
      continue;
    }
    const heading = typeof item.heading === "string" ? item.heading.trim() : "";
    const body = typeof item.body === "string" ? item.body.trim() : "";
    if (heading || body) blocks.push({ kind: "text", id: item.id, heading, body, position: position++ });
  }
  return {
    ...(blocks.length ? { blocks } : {}),
    ...formAppearance(form),
    title: form.title ?? view.name,
    description: form.description ?? "",
    submitText: form.submitText ?? "Submit",
    successText: form.successText ?? "Thanks, your response was recorded.",
    fields: items.map(({ ff, f }) => ({ id: f.id, name: ff.label || f.name, help: ff.help ?? f.description ?? "", required: !!ff.required, type: f.type, options: f.options })),
  };
}
