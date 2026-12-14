# 0005. Bound query results

Status: Accepted

The current web client and REST implementation can materialize all matching IDs. Use stable sort keys with record ID as a tie breaker. Bind cursors to the query, permissions and ordering version. Refresh stale windows instead of mixing incompatible results.

Use cursors for adjacent windows. Evaluate sparse position anchors for jumps and grouped navigation. Retain bounded offsets for small results and public v1 compatibility. Return first results before expensive counts, and label pending counts. Do not substitute a partial result for an exact answer.

Separate text search from structured comparisons. Preserve Unicode behavior and check search support in both runtimes before choosing an index. Filter unauthorized fields before search and aggregation. Measure against the [performance targets](../performance-targets.md).
