# Separate metadata and record subscriptions

Status: Awaiting user validation
Phase: 5
Blocked by: 03, 06

Extract metadata, window caching, synchronization, history and pending mutations behind BaseClient. Use TanStack Query only for metadata. Ensure stale requests cannot overwrite new view results, permission loss clears affected state and a disconnected editor preserves the current draft. Measure cache bytes and rerenders.

## Implementation

- `src/web/base/clientState.ts` separates TanStack Query metadata, record windows, pending edits and undo history. `src/web/base/baseSync.ts` owns connection state, presence, retries and sequence checks.
- `src/web/base/client.ts` separates subscriptions, deduplicates reads, aborts superseded queries and clears local data on permission loss. Grid and gallery keep loaded ID prefixes until issue 10. Calendar, timeline and board use separate pages.
- `RecordModal.tsx`, `GridView.tsx` and `editors.tsx` keep active editors mounted across cache refreshes. Dirty text retains its original revision callback. There is no offline write queue.
- `test/unit/base-client.test.ts` covers stale responses, cache limits, overlapping edits, render isolation, access loss and draft replacement.

## Pending user checks

No checks or measurements have run for this issue.

1. Run `bun install --frozen-lockfile`, `bun run typecheck`, `bun run test:unit test/unit/base-client.test.ts test/unit/toolbar.test.ts`, `bun run test` and `bun run build`.
2. Throttle requests. Switch searches, date ranges and grouped views while counts and summaries are pending. Check that only the latest results appear. Verify page controls on calendar, timeline and board in both themes and at mobile widths.
3. Disconnect with a dirty editor. Edit the same record in another session and reconnect. Check that the draft remains and a stale save cannot overwrite the other session. Check edit, undo, redo and permission revocation during pending reads and writes.
4. Select `GridView` in React DevTools and inspect `client.diagnostics()` on its client prop. Record `windows`, `rows`, `bytes` and `renders` before and after scrolling through 5,000 records, then after 100 cursor events and a write to another table. Repeat with the gallery. Record the runtime, row shape and render deltas. The grid draws remote cursors. The metadata subscribers and gallery should not rerender for cursor traffic.
5. Check the ten-window limit and 16 MiB serialized row budget. A single oversized row can exceed the budget. Compare payload bytes with a browser heap snapshot separately. See [browser state](../../../docs/architecture.md#browser-state).
