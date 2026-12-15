# Qualify portable recovery and failover

Status: In progress
Phase: 9
Blocked by: 07, 13

Execute a consistent logical export and isolated restore in both directions. Verify keys, checksums, links and permissions before enabling outbound jobs. Record time and data loss. Separately exercise node loss, partition and stale owner recovery. Withhold the high availability profile unless exclusive writes and recovery objectives are demonstrated.

## Implementation evidence

`src/worker/recovery/control-plane.ts` exports encrypted D1 sections and restores them in one write batch on an empty migrated target. The [D1 drill](../../../docs/deployment-profiles.md#d1-recovery-drill) lists the key requirements, omitted credentials and size limits. `test/worker/recovery.test.ts` covers the round trip and rejection cases.

`src/worker/recovery/files.ts` encrypts file chunks and checks the target against an authenticated manifest. `BaseStore.recoveryFiles` reads current and retained references without invoking cleanup. `test/worker/recovery-files.test.ts` covers inventory, missing or changed objects, corrupt chunks and isolated R2 recovery.

`src/worker/recovery/base.ts` captures one small base and checks links, row contents and ID counters during transactional restore. `src/worker/base/physical.ts` shares the table definitions with normal schema edits. `test/worker/recovery-base.test.ts` covers record history, match indexes, links, pending work, credential exclusion and rollback. No checks have run yet.

`scripts/recovery.mjs` coordinates version 2 archives through the maintenance Worker. `src/worker/recovery/pages.ts` pages D1 and base tables. `src/worker/recovery/maintenance.ts` blocks regular traffic and gates restore and promotion. `docker/ownership.mjs` adds Linux volume exclusion and a generation check. The [operator runbook](../../../docs/recovery.md) requires external fencing. No automatic failover is enabled.

## Remaining work and user checks

- Run `bun run typecheck` and `bun run test test/worker/recovery.test.ts`. Check the D1 drill with separate bindings in both profiles.
- Run `bun run test test/worker/recovery-files.test.ts test/worker/attachments.test.ts test/worker/revisions.test.ts`. Repeat the [attachment drill](../../../docs/deployment-profiles.md#attachment-recovery-drill) between R2 and S3.
- Run `bun run test test/worker/recovery-base.test.ts test/worker/engine.test.ts test/worker/value-match.test.ts test/worker/jobs.test.ts`. Repeat the [base drill](../../../docs/deployment-profiles.md#base-recovery-drill) on both runtimes. Check empty tables, deleted high IDs, AI and automation queues and delivery history.
- Run `bun run test test/unit/recovery-cli.test.ts test/unit/storage-ownership.test.ts test/worker/recovery-maintenance.test.ts` on Linux and `bun run build:docker`. Exercise all four commands against disposable targets. Interrupt restore and confirm an ordinary restart cannot serve application data or run jobs. Check the liveness and readiness probes separately.
- Restore each profile into the other. Record the last acknowledged write, restored write, interruption time and time to safe promotion.
- Isolate the active node, prove it cannot write before promoting the standby and reconnect the stale node. Repeat after node loss. Record ownership evidence and check for duplicate job delivery.
