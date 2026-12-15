# Plan: Base UI form controls

Goal: every native `<select>` becomes the shared `Combobox` ([src/web/Combobox.tsx](../src/web/Combobox.tsx)), and every native `type="checkbox"` / `type="radio"` becomes a Base UI component (`@base-ui/react` 1.9.0, already installed).

## Current state

- `Combobox` already wraps Base UI's Combobox and is used in 19 files (about 75 call sites). Five native selects are left.
- No Base UI Checkbox, Radio or Switch is used yet. There are 25 native checkboxes in 16 files and 3 radios in 2 files.
- Three of the "checkboxes" are styled as switches (`.switch` in `auto.css`, `.fv-switch` in `views.css`). Base UI `Switch` fits these better than `Checkbox`.
- Out of scope: the grid's checkbox cells and row markers ([GlideGrid.tsx](../src/web/base/GlideGrid.tsx)) are drawn on canvas by Glide. The custom `role="radio"` colour swatches in [FieldDialog.tsx:176](../src/web/base/FieldDialog.tsx#L176) already have correct ARIA and can stay as they are. Converting them to `RadioGroup` is optional.

## Step 1: shared wrappers

Add them to [src/web/ui.tsx](../src/web/ui.tsx), or put them in a new `src/web/controls.tsx` with `controls.css`, following the pattern of `Combobox.tsx` and `combobox.css`.

```tsx
// Checkbox: Checkbox.Root + Checkbox.Indicator (check icon; dash when indeterminate)
<Checkbox checked onCheckedChange={(checked: boolean) => …} disabled? name? aria-label? className? />

// Switch: Switch.Root + Switch.Thumb
<Switch checked onCheckedChange disabled? aria-label? />

// RadioGroup + Radio: RadioGroup + Radio.Root + Radio.Indicator
<RadioGroup value onValueChange aria-label? name?>
  <label><Radio value="a" /> Label</label>
</RadioGroup>
```

Notes:
- Keep the existing `<label>` wrappers. Base UI supports a control inside a `<label>`, and it renders a hidden `<input>` for forms. Check that clicking the label text still toggles the control. If it does not, give each control an `id` and point the label at it with `htmlFor`.
- `onCheckedChange` receives `(checked, eventDetails)`, not an event. Every `e.target.checked` becomes `checked`.
- Styling uses state data attributes such as `[data-checked]`, `[data-unchecked]`, `[data-disabled]` and `[data-indeterminate]`. Use the existing tokens (`--accent`, `--line-2`, `--ok`, `--panel`) so light and dark both work. Size the checkbox at 16px (18px in `.checkbox-edit`) to match the current `accent-color` boxes.
- Port the `.switch` and `.fv-switch` visuals onto `Switch.Root` / `Switch.Thumb`, then delete the old rules:
  - `auto.css`: lines 13–19
  - `views.css`: lines 77–82
  - the `accent-color` rules in `styles.css:143`, `views.css:59,97,129` and `base.css:77`
- Note that `styles.css` has uncommitted changes in the working tree. Merge with care.

## Step 2: Combobox gaps

The current wrapper is controlled-only, and it passes `name` to the visible input, so a form would submit the label text, not the value. Two native selects depend on `FormData`.

- Recommended: convert those call sites to controlled state. This is the smallest change.
- Alternatively, extend `Combobox` with `name` on `Combobox.Root` plus `itemToStringValue={item => item.value}`, and add a `defaultValue` prop.

There is also an optional "compact" size for toolbar use (`.grid-navigation select` is 28px high and at most 180px wide). Add a `small` prop or `className="input input-sm"`.

## Step 3: replace selects (5)

| File | Control | Notes |
|---|---|---|
| [Settings.tsx:98](../src/web/pages/Settings.tsx#L98) | Theme | 3 static options |
| [Settings.tsx:304](../src/web/pages/Settings.tsx#L304) | Token workspace | `required`: Combobox has no required. The submit button is already disabled without `workspaceId`, so this is fine. |
| [Settings.tsx:307](../src/web/pages/Settings.tsx#L307) | Token base | `""` option = "All accessible bases". The wrapper treats empty-string options as real choices. |
| [Settings.tsx:311](../src/web/pages/Settings.tsx#L311) | Token access level | cast to `TokenLevel` |
| [PolicyEditor.tsx:96](../src/web/pages/PolicyEditor.tsx#L96) | Group role | options have no `value`; use `r.id` for both value and label |
| [Reader.tsx:39](../src/web/pages/Reader.tsx#L39) | Read-only table | |
| [InstanceDirectory.tsx:141](../src/web/pages/InstanceDirectory.tsx#L141) | Role (`name="role"`) | uses `FormData` (line 128): see step 2. The default is the first visible option, so derive the initial state from `ws.role`. |
| [InstanceDirectory.tsx:146](../src/web/pages/InstanceDirectory.tsx#L146) | Duration (`name="duration"`) | uses `FormData`; default `"hour"` |
| [GridView.tsx:107](../src/web/base/GridView.tsx#L107) | Field to clear | compact toolbar size; keep `aria-label` |

Wrapping `<label>Text<Combobox/></label>` is already used elsewhere. Where a label wraps the control, keep it, or switch to `id` + `htmlFor` as Settings does at line 90. Remove `.list-row select.input` (`pages.css:78`) and the `select` parts of `.grid-navigation` (`base.css:90,93`) after the swap.

## Step 4: replace radios (3) with RadioGroup

| File | Notes |
|---|---|
| [Settings.tsx:151-152](../src/web/pages/Settings.tsx#L151) | Signup policy. Keep the `<fieldset disabled>`. Base UI does not inherit a native fieldset's disabled state, so pass `disabled={action.busy}` to the `RadioGroup` too. |
| [FormSettings.tsx:68](../src/web/base/FormSettings.tsx#L68) | Layout cards. `.fv-layouts label.selected` can use `:has([data-checked])` or keep the class. |

## Step 5: replace checkboxes (25) and switches (3)

Switch:
- [AutomationsPage.tsx:124](../src/web/auto/AutomationsPage.tsx#L124): automation on/off (`.switch`)
- [FormView.tsx:146](../src/web/base/FormView.tsx#L146): include field (`.fv-switch`)
- [FormSettings.tsx:95](../src/web/base/FormSettings.tsx#L95): show branding (`.fv-switch`)

Checkbox:
- Automations: [Panels.tsx:111](../src/web/auto/Panels.tsx#L111) (field list), [Panels.tsx:141](../src/web/auto/Panels.tsx#L141)
- AI: [AiFieldOptions.tsx:108](../src/web/ai/AiFieldOptions.tsx#L108), [:116](../src/web/ai/AiFieldOptions.tsx#L116)
- Dashboard: [WidgetEditor.tsx:61](../src/web/dash/WidgetEditor.tsx#L61) (`check()` helper; one edit covers 5 toggles)
- Pages: [BasePrivacy.tsx:31](../src/web/pages/BasePrivacy.tsx#L31), [:35](../src/web/pages/BasePrivacy.tsx#L35); [PolicyEditor.tsx:79](../src/web/pages/PolicyEditor.tsx#L79), [:81](../src/web/pages/PolicyEditor.tsx#L81), [:100](../src/web/pages/PolicyEditor.tsx#L100), [:108](../src/web/pages/PolicyEditor.tsx#L108), [:115](../src/web/pages/PolicyEditor.tsx#L115); [NotificationSettings.tsx:34](../src/web/pages/NotificationSettings.tsx#L34)
- Base: [FieldDialog.tsx:200](../src/web/base/FieldDialog.tsx#L200), [:206](../src/web/base/FieldDialog.tsx#L206); [Toolbar.tsx:187](../src/web/base/Toolbar.tsx#L187); [Imports.tsx:116](../src/web/base/Imports.tsx#L116); [KanbanView.tsx:130](../src/web/base/KanbanView.tsx#L130); [cards.tsx:150](../src/web/base/cards.tsx#L150); [FormView.tsx:232](../src/web/base/FormView.tsx#L232); [PathLookupOptions.tsx:101](../src/web/base/PathLookupOptions.tsx#L101)
- Cell editor: [editors.tsx:151](../src/web/base/editors.tsx#L151). It uses `autoFocus`, but Base UI's root is not an `<input>`, so focus it with a ref in an effect. Keep `aria-label={field.name}`, and check that keyboard flows (Space toggles, Escape / `onDone`) still work inside the record panel and grid overlay.

Things to watch:
- Several `onChange` handlers ignore the event and just toggle (`PolicyEditor` 79/100, `cards.tsx`, `FormView` 146). They map directly to `onCheckedChange={() => toggle(...)}`.
- `NotificationSettings` uses `void toggle(e.target.checked)`. Keep the async call and the `disabled={saving || ...}` guard.

## Step 6: tests

- Add `test/unit/controls.test.ts` (happy-dom, same harness as [combobox.test.ts](../test/unit/combobox.test.ts)):
  - Checkbox renders `role="checkbox"` with `aria-checked`, fires `onCheckedChange(true)` on click, does nothing when disabled, and toggles when its wrapping label is clicked.
  - Switch renders `role="switch"`.
  - RadioGroup renders `role="radiogroup"`, arrow keys move the selection, and `onValueChange` gets the value.
- Extend the `FieldValueEditor` checkbox case in `combobox.test.ts` if one exists. Otherwise add a test there.
- Search tests for `input[type="checkbox"]` or `select` selectors and update them. None exist in `test/unit` today.

## Suggested order (one commit each)

1. Wrappers and CSS (no call sites yet)
2. Selects (Settings, PolicyEditor, Reader, InstanceDirectory, GridView)
3. Radios
4. Switches
5. Checkboxes, by area: auto/ai/dash, then pages, then base
6. Remove the dead native-control CSS, then run a final `grep -rn '<select\|type="checkbox"\|type="radio"' src/web` that should return nothing

## Checks for the user to run

`bun run typecheck`, `bun run test:unit`, and a manual pass over Settings (theme, tokens, signup policy), the instance directory access form, form view settings, the automations list toggle, record checkbox editing, and dark mode.
