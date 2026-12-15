# Extend the reviewed design across product workflows

Status: Awaiting user validation
Phase: 7
Blocked by: 02

Apply the workspace design to base navigation, account settings, administration and each view as its contracts stabilize. Preserve personal preferences separately from shared view configuration. Review responsive record editing, public forms, dark mode, focus recovery and screen reader labels. Capture comparative screenshots per workflow. Agree on an independent visual identity before release.

## Implementation

See the [workflow review](../../../docs/visual-redesign.md#workflow-review) for display preferences, shared view operations and the record list. The workspace palette is provisional. Issue 02 still needs review.

## User validation

No tests, typechecks, builds, screenshots or browser checks have run for this issue.

1. Run `bun run typecheck`, `bun run test` and `bun run build`. Include `test/unit/toolbar.test.ts`.
2. Capture before and after screenshots for workspace navigation, base navigation, account settings, instance directory, grid and record editor, gallery, kanban, calendar, timeline, form builder, public forms and dashboards. Use the same sample data at 390, 768 and 1440 CSS pixels in both themes. Include a long title and a permission restriction. Remove personal data and tokens before sharing screenshots.
3. Change the system theme while a grid or chart is open. Test each account override. Use two accounts in one browser and a second browser to compare favorites, sidebar state and row height. Inspect schema requests. Changing a preference must not write shared configuration.
4. Edit filters and sorts. Cancel, press Escape and click outside in separate trials. Confirm that only an explicit save updates the shared view. Check header shortcuts and repeat as a noncreator.
5. Page across records 200 and 201 in the list. Edit a record, navigate, reload the URL and close it. Repeat with search, grouped rows and a read-only account. Switch to the canvas and back. Check keyboard navigation, focus return after nested editors and dialogs, screen reader names, zoom, contrast and reduced motion.
6. Submit a public form in both layouts. Check required fields, error announcements, custom accents and focus after success. Review the admin directory with no matches and an expanded membership list.

## Results

Pending screenshots and user review. Record gaps here before closure. The independent name, logo and final palette still need approval before release.
