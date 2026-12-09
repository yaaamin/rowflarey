# TanStack Router migration plan

## Goals

- Preserve existing URLs and bookmarked links.
- Replace the custom routing layer with TanStack Router, not TanStack Start.
- Gain typed route parameters, search parameters, and navigation.
- Preserve lazy loading and the current UI.
- Avoid changing backend routes or data fetching during this migration.

## 1. Define the route tree

Use code-based routing initially. The route set is small, and this avoids introducing route generation and additional Vite configuration.

Preserve these routes:

| Area | URLs |
| --- | --- |
| Home | `/` |
| Authentication | `/login`, `/signup`, `/forgot`, `/reset`, `/verify` |
| Invitations | `/invite/$inviteId` |
| Settings | `/settings`, `/settings/$tab` |
| Base | `/base/$baseId` |
| Tables/views | `/base/$baseId/$tableId`, `/base/$baseId/$tableId/$viewId` |
| Dashboards | `/base/$baseId/dash/$dashId` |
| Automations | `/base/$baseId/automations`, `/base/$baseId/automations/$autoId` |
| Public forms | `/form/$shareId` |
| Shared views | `/share/$shareId` |

Use explicit index/child routes instead of relying on the custom router's optional-segment matching. Ensure `dash` and `automations` resolve as static segments, not table IDs.

For unknown URLs, preserve the current fallback to Home initially. A dedicated 404 page can be a separate change.

## 2. Introduce the router infrastructure

- Add `@tanstack/react-router`.
- Define the route tree and register its types.
- Replace the manual matching in `src/web/main.tsx` with `RouterProvider`.
- Put global UI, including `Toasts`, in the root layout.
- Preserve lazy page loading and spinner fallbacks.
- Add route-level error handling with a retry option.

A short-lived compatibility adapter can keep existing `Link` and `navigate` imports working while call sites are migrated. It must delegate entirely to TanStack Router, not retain a second History API implementation.

## 3. Preserve the base workspace lifecycle

This is the highest-risk part.

Currently, `BasePage` is keyed by `baseId`, so navigating between tables, dashboards, and automations in the same base preserves its `BaseClient` and WebSocket connection.

Preserve that behavior:

- Give `/base/$baseId` a persistent workspace layout.
- Keep the client lifecycle in that layout.
- Derive the selected table/view/dashboard/automation from child route matches.
- Pass those selections into the existing workspace UI.
- Recreate and close the client only when switching bases or leaving the workspace.

Avoid independently mounting `BasePage` in every child route, which would reconnect and reset workspace state.

## 4. Migrate navigation and search parameters

Replace custom-router usage across:

- `src/web/pages/Home.tsx`
- `src/web/pages/Auth.tsx`
- `src/web/pages/Settings.tsx`
- `src/web/base/BasePage.tsx`
- `src/web/base/Imports.tsx`
- `src/web/auto/AutomationsPage.tsx`
- `src/web/ai/AiFieldOptions.tsx`
- `src/web/limits.ts`

Use typed `Link`, `useNavigate`, and route params rather than interpolated URL strings where practical.

Define search validation for existing parameters:

| Area | Parameters |
| --- | --- |
| Authentication | `next`, `error`, `token` |
| Settings | `ws` |
| Base workspace | `record`, `import` |

Important details:

- Preserve the existing safe-return-path validation for `next`.
- Treat malformed query parameters gracefully.
- Audit whether each navigation should retain or clear search parameters.
- Keep external billing/auth redirects and CSV downloads as full browser navigations.
- Keep imperative navigation available to non-React utilities such as `limits.ts`.

## 5. Keep authentication and data loading stable

For this migration:

- Retain existing API calls and component-owned data fetching.
- Preserve existing signed-out redirects.
- Ensure redirect destinations include the relevant path and search parameters.
- Avoid introducing TanStack Query or moving everything into route loaders.

Centralizing authentication in `beforeLoad` can follow later. Doing it now would unnecessarily combine routing and data-lifecycle changes.

## 6. Remove the legacy router

Once all consumers are migrated:

- Remove `match`, custom History API handling, and location subscriptions.
- Remove the temporary compatibility adapter.
- Update the router mock in `test/unit/limit-toast.test.ts`.
- Confirm no SPA navigation still depends on the old implementation.

## 7. Verify behavior

### Automated checks

- TypeScript and production build.
- Route resolution, including static-vs-dynamic precedence.
- Search parameter validation.
- Safe authentication return URLs.
- Existing unit and Worker tests.

### Browser checks

- Direct loading and refreshing nested URLs.
- Back/forward navigation.
- Modifier-click and opening links in new tabs.
- Switching tables/views, dashboards, and automations without reconnecting the base.
- Switching bases closes the previous connection.
- Settings workspace selection.
- Record deep links and Airtable import links.
- Public forms and shared views remain accessible while signed out.
- `/scalar`, `/openapi.json`, and `/api/*` still reach the backend.

## Recommended implementation order

1. Add TanStack Router and the route tree.
2. Integrate the persistent base workspace layout.
3. Migrate navigation and typed search parameters.
4. Remove the old router.
5. Run regression checks.

## Scope

Frontend routing only: no backend changes, visual redesign, or data-fetching rewrite.
