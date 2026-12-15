# Bound web and REST queries

Status: Awaiting user validation
Phase: 4
Blocked by: 06

Replace complete ID collection in `base/store.ts` and `api-v1.ts`. Cover stable ordering, filter formulas, deferred counts, grouped windows and sparse jumps. Preserve public offsets. Compare typed projections with the existing query plan and document write cost, storage and CPU. Record a decision on single-object feasibility before advertising scale.

## Implementation

- `src/worker/base/query.ts` and `src/worker/base/store.ts` implement stable keyset ordering, bounded pages, sparse anchors, count requests and cursor invalidation. Aggregate and export reads consume batches.
- `src/worker/api-v1.ts`, `src/worker/records.ts` and `src/worker/mcp/tools-read.ts` request pages rather than every matching ID. The base evaluates formulas in order before pagination.
- `src/web/base/client.ts`, `GridView.tsx` and `Toolbar.tsx` request more pages on demand. The browser still retains the loaded prefix. Issues 09 and 10 cover cache ownership and navigation across unloaded pages.
- `src/worker/bench.ts` adds an isolated typed score projection experiment. Keep one object per base for now. Do not raise capacity or deploy the projection without [benchmark evidence](../../../docs/performance-targets.md#typed-projection-experiment).

## Pending user checks

No checks or benchmarks have run for this issue.

1. Run `bun run typecheck`, `bun run test:worker test/worker/engine.test.ts test/worker/api.test.ts`, `bun run test` and `bun run build`.
2. On Cloudflare and self-hosted workerd, compare adjacent and jumped pages with a full export. Include equal keys, empty values, grouped dates, Unicode search and nested groups. Verify that a stale cursor returns 409 after a write or role change. Revoked access must not return records.
3. Check the loaded count, pending count, scrolling, collapsed groups and Load more control on desktop and mobile. Test grid, gallery, board, timeline and calendar views. Check that a late count cannot replace a new search.
4. Verify REST formula and sort order with `pageSize`, `offset` and `maxRecords`. Compare MCP totals and shared view field visibility with the full result.
5. Record projection build bytes, rows read and written, CPU, latency and failures per runtime and size. Keep scale qualification open until those results and the concurrent workload checks are available.
