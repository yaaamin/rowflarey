# 0008. Separate navigation, metadata and record state

Status: Accepted

Keep React 18, Vite and TanStack Router. Routes own workspace, base, table, view and open record. Introduce TanStack Query for ordinary metadata only. Keep record windows, optimistic changes, undo, connection state and presence behind focused subscriptions on BaseClient. Preserve drafts during disconnects without promising offline writes.

Keep Glide Data Grid behind a renderer interface while its React compatibility is evaluated. Support explicit IDs, ranges and query snapshots with exclusions. Begin with 200 rows per window, one adjacent prefetch and ten cached windows, subject to a byte budget. Cancel obsolete queries and deduplicate pending requests.

Start the [visual redesign](../visual-redesign.md) on existing APIs before replacing grid data access. Keep shared view settings independent of personal preferences.
