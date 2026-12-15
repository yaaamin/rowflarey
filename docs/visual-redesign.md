# Visual redesign

Start in phase 1 with the workspace home. Do not wait for the query engine. Use `src/web/pages/Home.tsx` and the current membership response. Leave the existing public form changes independent.

## First review

Design the same workspace in four states: a new account with no memberships, an empty workspace, a populated workspace and an unavailable workspace after access changes. Show loading and request errors separately. Never imply that a failed request means the account has no memberships.

- Put the workspace switcher and account controls in a persistent navigation area. Keep the workspace name, search and permitted creation actions above the base list.
- Give each base one clear open action and a separate keyboard-accessible menu. Test long titles, similar names and many bases. Avoid invented activity or permissions that the API does not supply.
- With no membership, show account settings and instructions for obtaining access. Show invitations and workspace creation only when available. Keep the administrator directory separate from joined workspaces.
- Use a compact list on small screens. Preserve the same actions and focus order after navigation collapses.

Review light and dark screenshots at 390, 768 and 1440 CSS pixels. Check keyboard focus return, screen reader labels, zoom, contrast, reduced motion and narrow layouts. Target WCAG 2.2 AA. Record gaps rather than claiming compliance.

## Shared design

Start with a 4px spacing scale, text sizes of 12, 14 and 16px for metadata, controls and reading, and semantic colors for text, panels, borders, focus, danger and selection. Use CSS variables, cascade layers and CSS Modules. Support system theme and user overrides. Use Base UI for focus, keyboard handling and dismissible controls. Avoid changing every component before the first screen is reviewed.

## Rollout

Separate workspace navigation, base navigation and instance administration. Keep records, views and tables easy to reach while editing. Preserve shareable URLs for records and views. Provide a record-oriented mobile layout and accessible record detail alternative to canvas editing. Keep density, theme, sidebar state and favorites personal. Save shared filters and sorting only through explicit view operations.

Apply the accepted patterns to administration, grid editors, forms, other views, dashboards and settings as each area changes. Compare before and after screenshots and repeat core workflows in each change. The independent product name, logo and final palette remain open until visual review.

## Workflow review

`src/web/styles.css` defines the shared workspace colors and focus styles. The grid and dashboard charts read the same colors for canvas rendering. Account settings offer system, light and dark themes. Anonymous forms and shared pages follow the system theme.

`src/web/preferences.ts` stores the theme by account, favorites and desktop sidebar state by account and base, and row height by account, base and view. These choices stay in the browser. Existing shared row heights remain the default until a user chooses a personal height. Opening a narrow sidebar does not change the desktop preference. Favorites sort first without changing the default view.

Filter and sort panels hold drafts. Cancel, Escape and outside clicks discard the draft. Creators can save to the shared view. Users without schema access can apply changes to the current client without saving them. Grid header commands identify shared changes directly.

At 600 CSS pixels or less, grids open in a flat record list. The list shows 20 records per page in query order, including rows in collapsed groups. Switch off "Record list" to use the canvas, group controls and bulk selection. Opening a record or navigating between records updates the `record` search parameter. Closing the record clears it. Linked records and dashboard overlays do not replace the underlying view URL.

Capture the same fixtures before and after the rollout at 390, 768 and 1440 CSS pixels. Use both themes and record the browser, zoom and any accessibility gaps. The [issue 11 checklist](../.scratch/modernization/issues/11-visual-rollout.md) lists workflows. Screenshots and design approval are pending.
