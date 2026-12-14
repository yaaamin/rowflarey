# Deployment profiles

This is a target design. Follow [self-hosting](self-hosting.md) for current installation instructions.

| Profile | Runtime and persistence | Availability |
| --- | --- | --- |
| Native Cloudflare | Wrangler deploys Workers, Durable Objects, D1, R2, assets and cron triggers. | Assess each managed service and plan separately. |
| Standard self-hosted | Docker runs the Node launcher, Miniflare and workerd. Persist local bindings under `/data`. | One active process. Expect downtime during replacement. |
| High availability, planned | Kubernetes with exclusive storage ownership, fencing and standby capacity. | Active-passive only after failover drills. |

Never point multiple Miniflare processes at the same writable state. The current single-replica Helm deployment is not proof of automatic failover. Before promotion, fence the old owner, establish consistent storage, resume alarms and cron dispatch once, and reconnect browsers. Exercise node loss and network isolation. Active-active routing and rolling stateful upgrades remain deferred.

Keep R2 native on Cloudflare and local through Miniflare by default. Only S3-compatible external object storage is in scope. Cover conditional and range reads, streaming writes, listing, cleanup, AI inputs and Airtable imports in adapter tests. Do not substitute object storage for SQLite volumes.

## Operations

Deployment restrictions override instance policies. Workspace policy can narrow them. Personal preferences never grant access. Validate configuration before accepting traffic. Keep secrets outside the bundle. Rotate encryption keys with explicit key IDs and recovery instructions.

Emit structured logs with request IDs, query duration, job backlog, failure counts, socket counts and restore status. Support Cloudflare observability and optional external telemetry. Keep liveness independent of temporary storage failures. Readiness must reflect safe ownership and migration state.

| Recovery target | Standard | High availability |
| --- | --- | --- |
| Maximum data loss | 24 hours | 5 minutes |
| Time to restore | 4 hours | 15 minutes |
| Retention | 30 days | 30 days |
| Recovery copies | Daily | Continuous or equivalent |

These are unverified objectives. Require automated restoration checks for high availability. See [backup decision](adr/0010-backups.md). Publish our own multi-architecture image and Helm chart before directing operators to independent releases.
