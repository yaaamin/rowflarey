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
