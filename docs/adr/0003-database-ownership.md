# 0003. Keep one active writer per base

Status: Accepted

D1 owns accounts, sessions, workspaces, membership and the base registry. Each base's Durable Object owns records, schema, links, local transactions and jobs. Scale independent bases before partitioning a single base.

D1 and object writes do not share a transaction. Use durable retryable propagation for membership changes and fail closed when authority is uncertain. Route requests to the active owner. Never authorize concurrent writers to the same SQLite files. Revisit ownership only with workload evidence.
