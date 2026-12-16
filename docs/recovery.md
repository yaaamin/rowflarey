# Portable recovery and owner replacement

This is an offline operator workflow for issue 14. It has not been qualified on either deployment profile. Rehearse on disposable infrastructure first. Keep independent infrastructure snapshots and the original buckets until restoration has been demonstrated. There is no automatic promotion or high availability claim.

## Access and prerequisites

Use the same application revision on both ends. The version 2 command archives D1 schema 0014 and base storage version 3. Restore schema 0012 command archives with the revision that captured them. Notification settings are archived; notifications are not. Archives from storage version 2 restore only with the release that captured them. The version 1 per-component fixtures in [deployment profiles](deployment-profiles.md) are separate and not interchangeable with this format.

Use a trusted operator host with Node.js 22 and enough disk for the archive. The operator can read all user data. Supply variables through a secret manager, not command arguments or source control. Generate each random secret independently with `openssl rand -hex 32`.

| Variable | Where | Purpose |
| --- | --- | --- |
| `ARCHIVE_KEY` | Operator only | 64 lowercase hex digits for AES-256-GCM. Store a recovery copy separately. |
| `ARCHIVE_KEY_ID` | Operator only | Stable identifier for that archive key. Record the identifier with the archive. |
| `RECOVERY_URL` | Operator only | Dedicated HTTPS origin, or `http://127.0.0.1:8787` over a private tunnel. |
| `RECOVERY_TOKEN` | Operator and current maintenance deployment | 64 lowercase hex digits. Use a new value for each deployment. Anyone with it has administrative data access. |
| `RECOVERY_MODE` | Maintenance deployment only | `backup` on the source, `restore` on the target. Any other nonempty value blocks application access. |
| `RECOVERY_PROMOTE` | Target only, after review | Exact capture UUID printed by the CLI. Do not set during restore. |
| `SECRET_KEY` | Both deployments | Original credential encryption secret. Keep a separate recovery copy. The archive key cannot decrypt stored mail and AI credentials. |

Restrict network access to the operator before enabling maintenance. Do not expose the endpoint to public traffic. Disable request and response body logging, header logging and caching. The operator and Worker exchange plaintext data over the protected connection. The operator encrypts each part before writing to disk. The deployment must have access only to its own data stores. Keep email, webhooks, AI and arbitrary outbound traffic blocked. Permit only the required storage provider.

## Capture

1. Finish any Airtable import. Record the last acknowledged commit and its time in an independent log. Stop direct D1 and object-store writers. Drain requests, scheduled tasks and external dispatchers. Disconnect clients. Disable any other deployments that share the same storage.
2. Set the source token and `RECOVERY_MODE=backup`. On Docker, stop the old container before mounting the volume in the maintenance container. On Cloudflare, deploy to the existing bindings, route all traffic to the maintenance version and wait for the old version to drain. Never split traffic between versions. Maintenance replaces application request handling, stops cron dispatch and defers alarms. `/api/live` remains available. `/api/config` returns 503. For Helm, use a private pod port-forward because the pod is not ready.
3. On the operator host set the source URL, source token, archive key and key ID. Choose a new directory outside the checkout and application volume. Run:

```sh
bun run recovery backup /secure/drill-001
bun run recovery verify /secure/drill-001
```

`node scripts/recovery.mjs` accepts the same arguments. The command walks D1, the bases that D1 identifies, and each base's tracked uploads, live attachment cells and retained deletions. It checks foreign keys, scoped grants, stored credential decryption and both sides of record links. Two passes must produce the same SHA-256 hashes. This comparison does not replace fencing other writers. The command publishes `manifest.bin` last, after reading the encrypted parts back. A directory without that manifest is incomplete. Discard it and retry in a new directory.

`verify` works offline with only the archive key and key ID. It authenticates the manifest, checks part ordering and verifies every part. Keep the printed digest, capture ID, counts and timestamps in a separate log. Retain independent copies according to your deployment policy. The CLI does not expire archives.

For a backup only, remove the source recovery variables and restart the application once verification succeeds. For migration, keep the original deployment fenced until cutover or rollback.

## Restore and promotion

1. Provision empty D1, a new Durable Object namespace and a separate empty bucket or a new self-hosted data directory. Set `RECOVERY_MODE=restore`, the original `SECRET_KEY`, a fresh token and the target's storage configuration **before the first application start**. Do not initialize the instance. Remove setup and adoption secrets. Point the operator's URL and token at the target.
2. Run `bun run recovery restore /secure/drill-001`. The command authenticates the entire local archive before contacting the target. The target migrates D1 without seeding instance settings and creates `_rowflare_restore`. That table blocks ordinary initialization and alarm execution across restarts. The command imports pages, then reads back every table and attachment. It records verification only if the complete comparison succeeds. It does not start jobs.
3. On any failure, keep the target isolated. Partial pages and files may remain. Discard the disposable target and retry with fresh bindings. Do not manually drop the interlock. If promotion alone was interrupted, leave maintenance on and check the marker before retrying. Setting an alarm again replaces the existing alarm.
4. Compare the printed counts and digest with the independent log. Review membership roles, suspensions, restricted readers, enterprise groups and the last committed record. Confirm deployment authentication policy, OIDC issuer, credential keys and app origin. Sessions, temporary grants, email codes, reset credentials, invitations, shares and personal tokens are omitted. Service accounts are revoked. Queued bulk edits become denied. Reissue links and credentials deliberately. Review webhook secrets and any external deliveries with uncertain outcomes. Never run two copies of the same jobs.
5. Confirm the old owner has lost write access. Set `RECOVERY_PROMOTE` on the target to the exact approved capture UUID, keeping `RECOVERY_MODE=restore`. Run `bun run recovery promote /secure/drill-001`. The command compares the target again, arms one alarm per base and removes the interlock. Maintenance still prevents execution. Remove all three recovery variables, restart the target, and enable outbound dispatch only on that owner. Verify readiness, reconnect clients and record the time of the first successful authorized write.

The database pages have no 4 MiB total archive limit. The CLI uses up to 40 D1 rows or 500 base rows per page. It stops adding base rows after about 2 MiB. Provider limits still apply to individual queries, records, requests, link checks and files. One attachment must fit in an HTTP upload and in operator memory. The operator retains the part hash list and the current base's file inventory. The command does not resume partial imports or provide an online snapshot. Measure these limits before production use.

## Linux volume ownership

The Linux launcher takes a nonblocking `flock` on `DATA_DIR/.rowflare.lock` before starting Miniflare. Another cooperating launcher on the same lock domain cannot start. Do not remove the lock file. Use storage with working advisory locks. Non-Linux launches are for development and do not provide this protection. A file lock cannot prove that a partitioned node has lost storage access.

For a manual standby promotion, keep the standby stopped. Fence the old node through the infrastructure control plane. Confirm power-off or revoke its storage and external write access, including S3. Confirm the old workerd process has stopped and the volume has detached. Do not proceed on a timeout or a missing heartbeat. Attach the volume exclusively to the replacement. With the current generation, initially zero, run once on that volume:

```sh
DATA_DIR=/data STORAGE_GENERATION=0 node docker/ownership.mjs advance --fenced
```

The command requires the volume lock and the expected generation. `--fenced` is an operator attestation, not remote fencing. Set `STORAGE_GENERATION` on the replacement launcher to the printed number. The previous configuration now fails at startup against that volume. A restored volume snapshot can contain an older generation. Isolate old machines and stale storage copies independently. On Kubernetes use one replica, `Recreate` and a storage provider with exclusive attachment. Prefer `ReadWriteOncePod` where supported. Do not force-delete a partitioned pod as a substitute for fencing.

## Drill record

Repeat Cloudflare to self-hosted and self-hosted to Cloudflare with separate test accounts and a harmless outbound sink. Separately exercise node loss, network partition, failed concurrent startup, and return of a stale owner. Keep automatic failover disabled. Record for each trial:

- Application revision, provider, capture ID, digest, counts, last acknowledged record and UTC timestamp.
- Outage start, last recovered record and timestamp, first safe write, missing commits and duplicate delivery IDs.
- Old owner, fencing evidence, storage generation, new owner and result of the stale owner restart attempt.
- Data loss interval between the last acknowledged and recovered writes, and total outage until safe writes resume. CLI elapsed time alone is not recovery time.

Compare results with the [unverified recovery targets](deployment-profiles.md#operations). Record failures as well as successful trials in issue 14.

### Recording a trial

`scripts/drill.mjs` measures the application side of a trial from the operator host. It writes numbered markers through the public REST API, records which ones the promoted target returns and counts repeated outbound deliveries. It does not fence, capture, restore or promote anything. Keep the runbook steps above and record fencing evidence yourself.

Use a disposable base with a text field on both sides. Create a write-scoped personal access token for that base. Restore omits personal tokens, so create a new token on the target after promotion. Set the variables through a secret manager:

| Variable | Purpose |
| --- | --- |
| `DRILL_URL` | HTTPS origin, or loopback HTTP, of the current owner |
| `DRILL_TOKEN` | Write-scoped personal access token for `DRILL_BASE` |
| `DRILL_BASE`, `DRILL_TABLE`, `DRILL_FIELD` | Base ID, table ID or name, and a text field name without braces |
| `DRILL_INTERVAL_MS` | Time between writes and probes, default 1000 |
| `DRILL_STOP_AFTER` | Consecutive failed writes before the writer stops, default 10 |
| `DRILL_PROBE_TIMEOUT_MS` | How long the probe waits for a safe write, default 4 hours |
| `DRILL_RPO_MINUTES`, `DRILL_RTO_MINUTES` | Objectives for the result, default 1440 and 240. Use 5 and 15 for high availability trials. |

```sh
bun run drill start /secure/trial-001
bun run drill sink /secure/trial-001   # optional, in a separate shell
bun run drill write /secure/trial-001  # against the source until it stops answering
```

The writer records each attempt as acknowledged, rejected or uncertain. A timeout is uncertain because the write may have committed. For a planned migration, stop the writer before maintenance begins. For a failover trial, leave it running until the outage stops it. Then point `DRILL_URL` and `DRILL_TOKEN` at the promoted owner and run `bun run drill probe /secure/trial-001`. The probe reads every marker of this trial, then attempts one write. The first acknowledged probe write is the first safe write.

The sink listens on `127.0.0.1:8788` by default and answers every request with 204. Configure a test automation to post to it with an `x-drill-delivery` header or a JSON `delivery` field that names one logical delivery, such as the record ID. Without a key the sink compares body hashes. It stores keys, never bodies. Automations refuse private addresses unless the disposable deployment allows them, so expose the sink through a tunnel you control.

Record the facts the CLI cannot observe. Each note is one line. Do not put secrets in notes.

```sh
bun run drill note /secure/trial-001 check recovery-cloudflare-to-selfhost
bun run drill note /secure/trial-001 revision "$(git rev-parse HEAD)"
bun run drill note /secure/trial-001 operator "Release operator"
bun run drill note /secure/trial-001 source cloudflare
bun run drill note /secure/trial-001 target selfhost
bun run drill note /secure/trial-001 captureId <capture UUID>
bun run drill note /secure/trial-001 digest <archive digest>
bun run drill report /secure/trial-001 /secure/evidence
```

Checks are `recovery-cloudflare-to-selfhost`, `recovery-selfhost-to-cloudflare`, `failover-node-loss`, `failover-partition` and `failover-concurrent-start`. Restore checks need `source`, `target`, `captureId` and `digest`. Failover checks need `target`, `oldOwner`, `fencing`, `generation`, `newOwner` and `stale refused <detail>` or `stale accepted <detail>`. Profiles are `cloudflare`, `selfhost` and `helm`.

`report` writes `report.md` and `summary.json`. It lists the last acknowledged and last recovered writes, missing acknowledged writes, recovered uncertain writes, the data loss interval, the outage from the first failed write until the first safe write, and duplicated delivery keys. A trial fails when it exceeds an objective, recovers a rejected write, repeats a delivery or accepts a stale owner. It is incomplete without the required notes, an acknowledged write and a safe write. With a second directory, a complete report also writes [qualification evidence](release-qualification.md#qualification-report). Times come from the operator clock. Keep the runbook record as the primary evidence.
