# Separate metadata and record subscriptions

Status: Planned
Phase: 5
Blocked by: 03, 06

Extract metadata, window caching, synchronization, history and pending mutations behind BaseClient. Use TanStack Query only for metadata. Ensure stale requests cannot overwrite new view results, permission loss clears affected state and a disconnected editor preserves the current draft. Measure cache bytes and rerenders.
