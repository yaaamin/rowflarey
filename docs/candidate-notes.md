# Rowflarey 0.2.0-rc.1 — draft

Unpublished candidate for evaluation on disposable data. No deployment profile has qualified for production. Add the source commit, artifact digests and [qualification evidence](release-qualification.md) before distribution.

Rowflarey is an independent distribution under AGPL-3.0-only. See [NOTICE](../NOTICE) for attribution. The proposed release changes visible branding and distribution locations while retaining historical storage identifiers, configuration keys and Helm selector defaults. It adds opt-in [operation logs](self-hosting.md#operation-logs), an offline [recovery procedure](recovery.md) and [benchmark tooling](performance-targets.md#automated-worker-measurements).

| Deployment | Candidate scope | Outstanding evidence |
| --- | --- | --- |
| Native Cloudflare | Workers, D1, Durable Objects and R2 | Staging, cron, reconnect, rollback and workload results |
| Docker on Linux AMD64 and ARM64 | One active owner of persistent `/data` | Native image runs, restart and workload results |
| Helm | Single replica with downtime during replacement | Install, prior-version upgrade and rollback on representative storage |

Preserve the existing encryption key, storage and release identity. Back up data and attachments before an upgrade. A Helm rollback does not undo database migrations. Follow the [rollback decision](release-qualification.md#rollback-decision) if the earlier reader cannot use the upgraded data.

The inherited 125,000-record scope is not a measured guarantee. Million-record fixtures and typed projections are experiments. External S3, enterprise identity, portable restore and failover still require separate trials. Do not run multiple writers on one volume.
