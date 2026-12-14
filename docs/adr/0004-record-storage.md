# 0004. Keep JSON records and selective projections

Status: Accepted

Keep one physical table per user table, JSON values keyed by field ID, fractional ordering and indexed link tables. Treat materialized fields as derived values. Track dependencies across tables, detect cycles and mark stale values during batched recomputation.

Prior measurements in [architecture](../architecture.md) show that JSON expression indexes tripled write costs. Do not enable them by default. Evaluate typed side tables for saved-view fields with bounded backfill, write maintenance, usage accounting and removal budgets. Add usage-driven selection only after measuring the deterministic policy.

Retain deleted records and schema objects for 30 days by default. Preserve identifiers and relationships where possible. Define attachment retention before enabling purge so live recovery references survive cleanup.
