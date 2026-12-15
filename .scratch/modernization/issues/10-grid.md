# Integrate windowed grid navigation

Status: Awaiting user validation
Phase: 6
Blocked by: 07, 08, 09

Isolate Glide rendering. Remove whole-list dependencies in `GridView.tsx` and `gridGroups.ts`. Demonstrate arbitrary jumps, collapsed groups, keyboard ranges, paste, fill, drag, undo and query selection with exclusions across unloaded windows. Record frame times and memory. Provide accessible record editing outside the canvas.

## Implementation

`GridView.tsx` delegates canvas work to `GlideGrid.tsx`. `gridWindows.ts` resolves record offsets in 200-record pages. `gridGroups.ts` maps display positions to query offsets using ordered counts. The [architecture](../../../docs/architecture.md) describes limits, snapshots and bulk actions.

## User validation

No tests, typechecks, builds, browser workflows or measurements have run for this issue.

1. Run `bun run typecheck`, `bun run test` and `bun run build`. Include the grid layout and base client unit tests and the engine and job tests under workerd.
2. Use a disposable table of 125,000 records. Jump to 124,999, then 201. Inspect the network log for direct offsets rather than requests for preceding pages. Repeat with search, sorts and two grouping levels. Collapse a parent across several windows. Check header counts, hidden child state, group insertion and the last record.
3. Select rows 198 through 605 with the keyboard. Copy, paste, fill down, fill right, clear, undo and redo. Check the first and last cells, skipped headers and unchanged neighbors. Paste past the end and check the creation count. Drag a record across windows in both directions without sorting. Undo and redo each move. Try a different group and a range above the documented limits.
4. Apply search and filters. Choose Select all matching. Exclude a distant record by number and another via the context menu. Clear a disposable field. Check the job count, exclusions and collapsed records. Repeat with a concurrent edit before submission. Verify that the client discards stale selection or the server rejects it.
5. Without using the canvas, enter a record number, choose Open record, edit named fields and navigate across records 200 and 201. Repeat with a screen reader and a read-only account.
6. In React DevTools select `GridView`. Run `await $r.props.client.measureGrid()` in the console and scroll for 15 seconds. Repeat with grouping and distant jumps. Record browser, display refresh rate, row shape, p95 and longest frame intervals, dropped frames from a browser trace, peak row bytes and peak memory above the idle application. The optional JavaScript heap sample excludes canvas and other browser allocations. Use the browser task manager for process memory. Compare with the [targets](../../../docs/performance-targets.md).

## Results

Pending user validation. No performance claims yet.
