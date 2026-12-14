# Redesign workspace home on current data

Status: Awaiting user validation
Phase: 1

Use the [visual brief](../../../docs/visual-redesign.md). Introduce semantic CSS tokens and Base UI controls in `Home.tsx`. Distinguish empty membership, empty workspace, loading, unavailable and populated states. Keep creation policy and direct URLs intact. Review screenshots in both themes at all three widths and demonstrate keyboard-only workspace switching. Do not wait for query pagination.

## Comments

`src/web/pages/Home.tsx` and `Home.module.css` now use Base UI menus, direct base links, local search and distinct access, loading and error states. See `test/unit/workspace-home.test.ts`. Review the 390, 768 and 1440 pixel layouts in both system themes. Check focus return, keyboard switching, creation, rename, deletion and stale links. No screenshots or automated checks have been run.
