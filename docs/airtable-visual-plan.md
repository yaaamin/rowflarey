# Airtable-style visual plan

This plan moves Rowflare's look closer to Airtable's: denser grids, a base header tinted with the base color, flat table tabs and a record dialog with a full-height comments column. It covers appearance and layout only. Behavior changes, such as drafts for hidden fields and sort reordering, are in [Airtable UI and UX adaptations](airtable-ui-ux.md). The type scale, theme support and review method come from the [visual redesign plan](visual-redesign.md), and this plan does not override them.

Copy layout, density and hierarchy, not identity. Do not use Airtable's name, logo, icon set or exact brand colors. The product name, logo and final palette are still open in the visual redesign plan, and colors below are proposals for visual review.

## Status

Phases 1 to 7 have a first implementation. Screenshots and the review below are still pending. The implementation differs from the phases below in these ways:

- **Tokens.** `--accent` itself became the blue interaction color, so its roughly 80 uses changed together. The previous orange is kept as `--brand`. `--base-tint` and `--base-tint-2` are declared on `.base-page`, not `:root`, because a custom property declared on `:root` would not pick up the per-base `--base-color` set lower in the tree.
- **Grid.** Row markers already showed numbers with a checkbox on hover, and the trailing row already added records, so only density, header colors and header weight changed. The floating expand button stays.
- **Toolbar.** "Record" and "Share view" stay where they were. The view caret menu is not added; the sidebar still opens view options.
- **Record dialog.** The large title is a heading, not an input, so the primary field keeps a single editor in the field list. The modal head shows the table name and position ("3 of 40"), and the record name stays in the dialog title for screen readers.
- **Home.** The workspace sidebar appears from 769px. Below that, the existing workspace switcher is used instead of a drawer. Base search stays in the workspace toolbar because it filters one workspace's bases.

## References

Mobbin screens of Airtable's web app, captured in 2026:

- Base grid: [grid view](https://mobbin.com/screens/edaf92ed-905c-49c7-87de-a8a9d1f4d2b5), [grid with favorites](https://mobbin.com/screens/dda31d0f-d996-4aef-81ed-2773e7a09870), [view share menu](https://mobbin.com/screens/fcb71c04-9de8-47d6-9d57-ea82310f3dc2), [add record menu](https://mobbin.com/screens/2f13f28c-7b99-4df6-92c0-dc227f536eb0).
- Home: [workspace home](https://mobbin.com/screens/ae274fcb-c66a-4370-bfec-09bf5ef8d25b), [all workspaces](https://mobbin.com/screens/c237cf4d-f348-4a2d-8f66-3baacc8b777f).
- Record detail: [expanded record](https://mobbin.com/screens/b00bbec2-ff84-4b01-a48b-d8085efba633), [blank record](https://mobbin.com/screens/d5086b09-2134-4fa2-8220-4995d24565be), [interface side panel](https://mobbin.com/screens/cc322990-5657-4322-ada6-6fcc5e7818bb).

What these screens have in common:

- **Density.** Grid rows are about 32px, with a header of the same height. Toolbar buttons are ghost buttons with a text label, not bordered buttons. Most borders are 1px hairlines and there are few shadows.
- **Base color as a frame.** The top bar is a pale tint of the base color. The table tab strip below it is a lighter tint, and the active tab is white and joins the toolbar. The base icon is a solid tile of the base color.
- **One place per job.** The header switches between Data, Automations and other areas. The tab strip switches tables. The sidebar switches views. The toolbar changes how the current view displays.
- **Active state by tint.** An applied filter, sort, group or color rule shows its toolbar button with a colored background, and each kind has its own color.
- **Record detail.** A wide modal with a large title input. Field labels sit to the left of values, with a type icon. Comments fill the right column, with the composer pinned at the bottom.
- **Home.** A persistent left sidebar (Home, Starred, Shared, Workspaces, and Create at the bottom), search centered in the top bar, and short horizontal base cards with a colored tile and "Opened X ago".

## What already matches

Most of the structure is already in place, so the work is mainly styling:

- [BasePage](../src/web/base/BasePage.tsx) has the header, table tabs, view sidebar and toolbar in Airtable's order. The header already reads `--base-color`, but only for a 3px top border.
- The view sidebar already has "Find a view" ([`.view-search`](../src/web/base/base.css)), favorites first and a create action.
- [ViewToolbar](../src/web/base/Toolbar.tsx) has ghost buttons for Hide fields, Filter, Sort, Group and Row height, and uses `.active` when one is applied.
- [GlideGrid](../src/web/base/GlideGrid.tsx) already draws field-type icons in headers (`HEADER_ICONS`) and reads its colors from CSS tokens in `gridTheme()`, so token changes reach the canvas.
- The record dialog already has a fields column and a comments and activity column (`.record-layout`, `.record-side` in [base.css](../src/web/base/base.css)).
- [Home](../src/web/pages/Home.tsx) has starred bases, search and tiles in the base color.

## Gaps

| Area | Today | Target |
| --- | --- | --- |
| Accent | Orange `#c4421a` for buttons, focus and selection | A neutral blue for interaction; the base color only frames the base |
| Base header | White, with a 3px colored top border; Automations and Share are bordered buttons | Base-tinted bar with a base tile, name and caret, and section tabs |
| Table tabs | Folder tabs on `--bg` with rounded tops | Flat strip in a lighter tint, white active tab |
| Toolbar | Same `.active` orange for every applied state | A tint for each kind: filter, sort, group, hidden fields |
| Grid | 34px rows and header, `--panel-2` header, 600 weight header text | 32px, white header, 500 weight, row numbers, hairline borders |
| Record dialog | 1080px modal, title in the modal head, labels above values, side column capped by `max-height` | Large title input, labels beside values, full-height comments column |
| Home | Top bar with a workspace switcher dropdown, large cards | Left sidebar, short cards, list or grid toggle |
| Hardcoded colors | `.chip` text `#2b2723`, `.tile` `#292635` on `#ffe2d5` | Tokens that work in both themes |

## Phases

Each phase can ship by itself. Phases 1 and 2 make the biggest difference for the least work.

### 1. Tokens

Files: [styles.css](../src/web/styles.css).

- Add an interaction accent, for example `#1d6fdc`, and use it for `--focus`, `--selection`, `.btn-primary` and input focus rings. Keep `--accent` as a separate value until the palette is decided, so it can still be renamed or removed.
- Add `--base-tint` and `--base-tint-2`, derived from `--base-color` with `color-mix(in oklab, var(--base-color) 14%, var(--panel))` and 7%. In dark mode, mix with `--bg` instead so text keeps enough contrast.
- Add hues for applied states: `--state-filter`, `--state-sort`, `--state-group` and `--state-hidden`, each with a background and an ink color for both themes.
- Reduce `--radius` from 8px to 6px and make `--shadow` lighter. Keep the 4px spacing scale and the 12, 14 and 16px text sizes from the visual redesign plan.
- Replace the hardcoded colors on `.chip` and `.tile` with tokens.

Done when: both themes pass contrast checks for text on the tints, and no component in `src/web` hardcodes the old accent.

### 2. Grid

Files: [GlideGrid.tsx](../src/web/base/GlideGrid.tsx), [base.css](../src/web/base/base.css).

- Change `ROW_HEIGHTS.short` from 34 to 32 and `headerHeight` from 34 to 32. Medium and tall stay the same. Row height stays a personal preference stored in [preferences.ts](../src/web/preferences.ts); only the default changes.
- In `gridTheme()`, set `bgHeader` to `--panel` and `bgHeaderHovered` to `--panel-2`, and use a lighter `borderColor` for vertical lines.
- Change `headerFontStyle` to `"500 12.5px"`. Keep `baseFontStyle` at 13px; it is grid density, not reading text.
- Show row numbers in the row marker column, and show a checkbox and expand control on hover. This can replace the floating `.grid-expand` button. Keep Shift+Space and the existing accessible names.
- Make select chips fully rounded with pastel colors that work as Glide themes, and use the same colors for `.chip` in the DOM.
- Make the add-field column (`.grid-add-col`) and the summary footer (`.grid-summaries`) use the header background and 32px height, so the grid has one consistent frame.

Done when: a 1440px screenshot shows about 25 rows on a standard table with no clipped text in short, medium or tall rows, and the record list below 600px is unchanged.

### 3. Base header and table tabs

Files: [BasePage.tsx](../src/web/base/BasePage.tsx), [base.css](../src/web/base/base.css).

- Give `.base-header` the `--base-tint` background and remove the top border. Put a solid base-color tile before `.base-name`. Keep the name editable inline.
- Replace the Automations button with section tabs centered in the header: **Data** (tables and views) and **Automations**. Use links to the existing routes with `aria-current="page"`, and keep the alert dot on Automations. Dashboards stay in the tab strip, where they are today.
- Change Share to a filled button on the right, after history, presence and notifications.
- Restyle `.table-tabs` as a flat strip in `--base-tint-2`. Remove the rounded tops and the overlap, make the active tab white so it joins the toolbar, and keep the chevron menu on the active tab only. "Add or import" becomes a `+` icon with the same label as its accessible name.
- Below 900px, the header still scrolls horizontally and the section tabs become an icon or a menu, so the base name stays visible.

Done when: with three bases in different colors, each base page is recognizable at a glance, and keyboard focus is visible on the tinted background in both themes.

### 4. View sidebar and toolbar

Files: [BasePage.tsx](../src/web/base/BasePage.tsx), [Toolbar.tsx](../src/web/base/Toolbar.tsx), [base.css](../src/web/base/base.css).

- In the sidebar, put "Create new…" above "Find a view", and give each view type a colored icon (grid blue, kanban green, calendar red, gallery purple, form pink, timeline orange). Mark the active view with `--selection` and a 500 weight.
- In the toolbar, show the view name with its type icon and a caret that opens the view menu. Today it is plain `<strong>` text and is hidden when the sidebar is open; keep that behavior.
- Give each applied state its own tint: Hide fields uses `--state-hidden`, Filter uses `--state-filter`, and so on. Keep the counts in the labels so the state does not depend on color, as [airtable-ui-ux.md](airtable-ui-ux.md#what-to-keep) requires.
- Move "Record" (add record) to the footer of the grid, as Airtable does, but only if the grid's last row also adds a record. Otherwise keep it in the toolbar.
- Use a filled tinted button for Share view, matching Share in the header.

Done when: with a filter and a sort applied, someone who has not seen the view can say which is which from the toolbar alone.

### 5. Record dialog

Files: [RecordModal.tsx](../src/web/base/RecordModal.tsx), [RecordPanel.tsx](../src/web/base/RecordPanel.tsx), [base.css](../src/web/base/base.css).

- Keep the 1080px width. Move the record title into a large text input at the top of the fields column, and move previous, next, copy link and close to a thin top bar.
- Lay out fields as a `minmax(120px, 160px) 1fr` grid with the label, including `FieldIcon`, on the left. Below 768px, stack labels above values as they are today.
- Make `.record-side` a full-height column with a `--panel-2` background. Keep the Comments and Activity tabs at the top, and pin the comment composer to the bottom instead of after the list.
- Keep the `record` search parameter, focus return and the mobile full-screen layout described in the visual redesign plan.

Done when: a record with 20 fields and 15 comments scrolls the fields and the comments independently, and the composer stays visible.

### 6. Home

Files: [Home.tsx](../src/web/pages/Home.tsx), [Home.module.css](../src/web/pages/Home.module.css).

- Replace the workspace switcher dropdown with a left sidebar: Home, Starred, Workspaces (each one a link) and Create at the bottom. Keep the account menu and notifications at the top right. Below 768px, the sidebar becomes a drawer opened from the top bar.
- Move base search to the center of the top bar.
- Make cards shorter (a 40px tile, 16px padding) and keep the star and options buttons. Add a list or grid toggle and store it with the other personal preferences.
- The API does not return a last-opened time today, so cards show no activity line. Add "Opened X ago" only after the server records it. Do not invent activity, as [visual-redesign.md](visual-redesign.md#first-review) requires.
- Keep the four states (new account, empty workspace, populated workspace, unavailable workspace) and keep loading and errors separate.

Done when: with 30 bases in three workspaces, switching workspace and opening a starred base each take one click.

### 7. Shared components

Files: [ui.tsx](../src/web/ui.tsx), [styles.css](../src/web/styles.css), [combobox.css](../src/web/combobox.css), [views.css](../src/web/base/views.css), [dash.css](../src/web/dash/dash.css), [auto.css](../src/web/auto/auto.css), [pages.css](../src/web/pages/pages.css).

- Reduce padding on popovers, menus and modals, and use the 6px radius and blue focus ring from phase 1.
- Check kanban, gallery, calendar, timeline, form, dashboard, automation and settings pages for colors or sizes that the token changes did not reach.

## Constraints

- Keep every route and URL search parameter. This plan does not change navigation, only how it looks.
- The canvas grid reads tokens when it renders. After a theme switch, confirm that `usePalette` recomputes and that no colors are cached.
- Keep the narrow layouts in [base.css](../src/web/base/base.css) at 600px and 900px: the sidebar overlay, the scrolling toolbar and the record list.
- Keep `prefers-reduced-motion` handling for the sidebar and modals.
- Do not change shared view settings as part of styling. Row height, sidebar state and favorites stay personal.

## Review

Use the method from the [visual redesign plan](visual-redesign.md#workflow-review): the same fixtures at 390, 768 and 1440 CSS pixels, in light and dark themes, with before and after screenshots for each phase. For each phase, also check:

- Contrast of text and focus rings on `--base-tint` with at least five base colors, including yellow and pale colors.
- Keyboard order in the header after the section tabs are added.
- Screen reader names for controls that lose their text label, such as the `+` in the tab strip and the row marker controls.

## Open decisions

- The interaction accent. Blue is the proposal; the final palette is still open.
- Whether the header section tabs should include Dashboards, which would move them out of the table tab strip.
- Whether to keep "Record" in the toolbar or move it to the grid footer.
- Whether the home sidebar should replace the workspace switcher entirely or sit beside it for people in one workspace.
