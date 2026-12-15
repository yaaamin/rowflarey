# Deployment profiles

This is a target design. Follow [self-hosting](self-hosting.md) for current installation instructions.

| Profile | Runtime and persistence | Availability |
| --- | --- | --- |
| Native Cloudflare | Wrangler deploys Workers, Durable Objects, D1, R2, assets and cron triggers. | Assess each managed service and plan separately. |
| Standard self-hosted | Docker runs the Node launcher, Miniflare and workerd. Persist local bindings under `/data`. | One active process. Expect downtime during replacement. |
| High availability, planned | Kubernetes with exclusive storage ownership, fencing and standby capacity. | Active-passive only after failover drills. |

Never point multiple Miniflare processes at the same writable state. The current single-replica Helm deployment is not proof of automatic failover. Before promotion, fence the old owner, establish consistent storage, resume alarms and cron dispatch once, and reconnect browsers. Exercise node loss and network isolation. Active-active routing and rolling stateful upgrades remain deferred.

Attachments use native R2 on Cloudflare or local R2 through Miniflare by default. Both profiles can use [external S3 storage](self-hosting.md#external-attachment-storage). Provider validation is pending in [issue 13](../.scratch/modernization/issues/13-storage.md). Keep SQLite volumes separate.

## Portable recovery

Use the [operator runbook](recovery.md) for the version 2 `backup`, `verify`, `restore` and `promote` commands. The CLI coordinates an offline maintenance deployment, paged database reads and local encrypted attachment copies. The Linux launcher takes a volume lock and checks the storage generation. External node fencing remains mandatory. The following version 1 drills test components separately.

## D1 recovery drill

`src/worker/recovery/control-plane.ts` has two internal functions for small offline fixtures. No HTTP route or production command exposes them. **This is not a complete backup.** D1 holds the base directory, not records, links, automation jobs or attachment bytes. Do not promote a D1-only restore.

1. Use an isolated source at migration 0011. Stop all writers before capture. Supply `exportControlPlane` with the D1 binding, a key ID, a separate AES-256-GCM `archiveKey` and the deployment's `SECRET_KEY` as `secretKey`. Store the key ID with the encrypted bytes. Keep both keys outside the archive and test access to them separately.
2. Apply migrations 0001 through 0011 to a fresh target without starting the application. Runtime setup writes `instance_settings`, which makes the target ineligible. Keep traffic, alarms, cron, email and outbound jobs off.
3. Call `restoreControlPlane` with the target binding, encrypted bytes and the same keys. Record the returned capture time, counts and SHA-256 checksum. The restore checks the archive and decrypts stored credentials before writing. It then compares a fresh D1 read with the archive. Discard the target on any error, including a readback error after commit.
4. Compare membership roles, suspensions, restricted readers, enterprise groups and audit events. Sessions, temporary grants, sign-in codes, reset links, personal tokens, invitations and public shares are omitted. Service accounts return revoked. Plan to reissue credentials and links after a complete recovery.

Format 1 uses one D1 batch per snapshot and one write batch. It loads all rows into memory and rejects plaintext archives over 4 MiB. D1 query and batch limits can reject smaller captures. Use `test/worker/recovery.test.ts` for the local fixture. The test reuses one isolated binding and does not prove cross-profile recovery.

## Base recovery drill

`src/worker/recovery/base.ts` captures one SQLite-backed Durable Object at storage version 3, including record comments and activity. The internal functions require a `BaseStore` with the AI and automation tables initialized, as in `BaseDO`. They do not expose a network endpoint. Format 1 is for small fixtures with at most 4 MiB of plaintext per base. A D1 snapshot and a base archive taken separately do not establish a consistent recovery point.

1. Stop all writes, drain in-flight requests and finish Airtable imports. An import checkpoint contains credentials, so capture refuses active imports. Unknown tables, including leftover import staging tables, also block capture. Investigate them on a copy.
2. Record a common timestamp and call `exportBase(store, baseId, keys, capturedAt)` inside the source object. Keep the encrypted bytes with the matching D1 and attachment archives. Capture checks both directions of record links against the pair tables. It retains revision history, deletion history, dashboards, AI queues, automation state and computation checkpoints. It strips bulk job sessions and marks queued bulk edits as denied in the archive. The source jobs remain unchanged.
3. Use a fresh object in an isolated target namespace with the same logical base ID. Do not call `store.init`. Keep alarms, traffic, cron and outbound access off. Call `restoreBase(store, baseId, bytes, keys)`. The restore recreates record, link and match tables with local schema definitions. It compares the restored rows and ID counters with the authenticated archive inside the same SQLite transaction. A mismatch rolls back that base.
4. Record the returned counts, checksum and capture timestamp. Compare linked records, view settings, deleted records and the next assigned record ID on a disposable copy. Regenerate the file inventory at the capture timestamp for the attachment drill. Review restored webhook secrets, origins and pending deliveries before any promotion. A successful base restore does not authorize jobs to resume.

## Attachment recovery drill

`src/worker/recovery/files.ts` uses `AttachmentStore` for the source, archive and target. Use separate disposable buckets. Keep writers and file cleanup paused throughout the drill. This module does not enforce the pause. Restore the [base database](#base-recovery-drill) separately.

1. Record a capture timestamp. Build the inventory with `{ baseId, sizes: store.recoveryFiles(capturedAt) }` inside the source base. The inventory includes tracked uploads, live attachment cells and unexpired deletions. A null size marks an older file without an upload record.
2. Call `exportFiles(source, archive, inventory, keys)` with the same key configuration as the D1 drill. Save the returned encrypted manifest with the capture timestamp and key ID. Keep the archive bucket's `recovery/` objects with the manifest. Each encrypted chunk holds up to 2 MiB of plaintext. An interrupted export may leave unreferenced chunks. Discard the disposable archive if capture fails.
3. For a file-only drill, reuse the source inventory. For a full recovery, regenerate it on the isolated restored base at the original timestamp. Call `restoreFiles(archive, target, inventory, manifest, keys)` with an empty target base prefix. The function authenticates all chunks before writing. It reads the target back and compares sizes, content types and SHA-256 hashes. Discard a failed target because a storage error can leave partial files.
4. Compare the returned file and byte counts. Open a restored attachment and recover a deleted record with a file. Repeat with R2 and external S3 in both directions. Record the elapsed time and provider limits. The encrypted manifest has a 4 MiB plaintext limit. Each chunk requires multiple provider requests, so a single Worker invocation can exceed its request quota.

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
