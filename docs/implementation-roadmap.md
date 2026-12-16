# Implementation roadmap

This is the approved target for an independent AGPL-3.0-only product. Keep the existing license and attribution. Choose a distinct name and publish our own images, chart and deployment links before an independent release. Preserve existing identifiers until migration is necessary. The [current architecture](architecture.md) and [glossary](../GLOSSARY.md) describe the baseline and terminology.

## Implementation progress

The user reported no issues during initial manual testing. The report did not specify which workflows or environments the tests covered.

Fourteen of 16 issues still need issue-specific validation. Issues 14 and 15 are in progress. No issues have been closed. Issue 08 needs benchmark results. Issue 09 needs cache and render measurements. Issue 10 needs frame times and memory measurements. Issue 11 needs comparative screenshots and visual review. Issues 12 and 13 need provider trials.

| Issue | Phase | Status | Changes or planned work |
| --- | --- | --- | --- |
| [01. Bun](../.scratch/modernization/issues/01-bun.md) | 0 | Awaiting user validation | Switched package scripts, CI and Docker to Bun. Kept Node.js and workerd. |
| [02. Workspace home](../.scratch/modernization/issues/02-workspace-home.md) | 1 | Awaiting user validation | Redesigned navigation and base search. Separated loading, empty, failed and unavailable states. |
| [03. Workspace reads](../.scratch/modernization/issues/03-workspace-contract.md) | 1 | Awaiting user validation | Extracted five Hono read routes and shared membership queries. Added request IDs and error decoding. |
| [04. Identity](../.scratch/modernization/issues/04-identity.md) | 2 | Awaiting user validation | Added the instance directory, audited self-assignment, suspension and WebSocket access renewal. |
| [05. Capabilities](../.scratch/modernization/issues/05-capabilities.md) | 2 | Awaiting user validation | Separated record and schema permissions. Added restricted bases, scoped tokens and session revocation. |
| [06. Revisions](../.scratch/modernization/issues/06-revisions.md) | 3 | Awaiting user validation | Added record revisions, guarded undo, bounded WebSocket replay and 30-day record recovery. |
| [07. Jobs](../.scratch/modernization/issues/07-jobs.md) | 3 | Awaiting user validation | Added resumable bulk updates, computation progress, deferred automation checks and safeguards against duplicate delivery. |
| [08. Queries](../.scratch/modernization/issues/08-windows.md) | 4 | Awaiting user validation | Bounded web and REST pages, added cursor checks and deferred counts, and added a typed projection benchmark. Measurements are pending. |
| [09. Client](../.scratch/modernization/issues/09-client.md) | 5 | Awaiting user validation | Separated metadata, bounded row windows, pending edits, history and WebSocket updates. Added cache and render counters. |
| [10. Grid](../.scratch/modernization/issues/10-grid.md) | 6 | Awaiting user validation | Added indexed grid windows, group counts, range operations, query selection with exclusions and record navigation outside the canvas. |
| [11. Visual rollout](../.scratch/modernization/issues/11-visual-rollout.md) | 7 | Awaiting user validation | Shared the workspace palette, added personal display settings and a mobile record list, and separated filter and sort drafts from shared saves. |
| [12. Enterprise controls](../.scratch/modernization/issues/12-enterprise.md) | 8 | Awaiting user validation | Added [REST service accounts](security-model.md#rest-service-accounts), OIDC with provider MFA, [read-only group roles](security-model.md#enterprise-data-policies) scoped by table, field and record, versioned automation approvals and audit events. |
| [13. Storage](../.scratch/modernization/issues/13-storage.md) | 9 | Awaiting user validation | Added [external S3 storage](self-hosting.md#external-attachment-storage) for attachments, imports, AI reads and cleanup. R2 remains the default. Provider comparison is pending. |
| [14. Recovery](../.scratch/modernization/issues/14-recovery.md) | 9 | In progress | Added [offline recovery commands](recovery.md), paged encrypted archives, restore isolation, separate promotion, Linux volume ownership checks and a [drill recorder](recovery.md#recording-a-trial) for data loss, outage and duplicate delivery. Cross-profile restoration and externally fenced failover trials remain open. |
| [15. Release](../.scratch/modernization/issues/15-release.md) | 10 | In progress | Added [candidate notes](candidate-notes.md), [operation logs](self-hosting.md#operation-logs), [manual staging](release-qualification.md#cloudflare-staging-rehearsal), native image checks, [Worker benchmarks](performance-targets.md#automated-worker-measurements), [Helm upgrade rehearsal](release-qualification.md#helm-upgrade-rehearsal), manual GHCR publication and a per-commit [qualification report](release-qualification.md#qualification-report). Execution, publication and measured results remain pending. |
| [16. Record collaboration](../.scratch/modernization/issues/16-record-collaboration.md) | 11 | Awaiting user validation | Added record comments with @mentions, per-record activity, in-app notifications and optional mention emails through instance mail. Base storage moves to version 3 and D1 to migration 0012. |

### Pending validation for issues 01 through 13

- Check a clean `bun install --frozen-lockfile`, then run `bun run typecheck`, `bun run test`, `bun run build` and `bun run build:docker`.
- Review the [workspace redesign](visual-redesign.md) at 390, 768 and 1440 pixels in both themes. Check keyboard navigation and missing workspace access.
- Back up D1 and rehearse migrations `0008_identity.sql` and `0009_capabilities.sql` on a copy. Verify the legacy editor mapping and 90-day token rotation window in the [security model](security-model.md).
- Use separate accounts to check temporary grant expiry, restricted base visibility, suspension and session revocation with a base open. Repeat on Cloudflare and self-hosted workerd.
- Rehearse the per-base storage migration on a copy. Check concurrent edits, stale undo, reconnects, permission changes and recovery of deleted attachments against [issue 06](../.scratch/modernization/issues/06-revisions.md).

- Interrupt a bulk update, change permissions and verify progress after restart. Check stale formulas, export refusal and uncertain HTTP and email delivery against [issue 07](../.scratch/modernization/issues/07-jobs.md).
- Check grouped page boundaries, stale cursors, formula offsets and exact counts against [issue 08](../.scratch/modernization/issues/08-windows.md). Run the [projection comparison](performance-targets.md#typed-projection-experiment) before changing the capacity target.
- Check stale searches, draft preservation, permission loss and paging against [issue 09](../.scratch/modernization/issues/09-client.md). Record the row cache bytes and render counts.
- Check distant jumps, collapsed groups, range edits, undo, query exclusions and keyboard record editing against [issue 10](../.scratch/modernization/issues/10-grid.md). Record frame intervals and peak memory.
- Compare the [visual rollout](visual-redesign.md#workflow-review) at 390, 768 and 1440 pixels in both themes. Verify personal preferences, shared saves, focus recovery and record links against [issue 11](../.scratch/modernization/issues/11-visual-rollout.md).

- Rehearse migrations 0010 and 0011, then check provider sign-in, reader isolation, credential rotation, audit history and queued operations against [issue 12](../.scratch/modernization/issues/12-enterprise.md).
- Run the [attachment contract](../.scratch/modernization/issues/13-storage.md) with local R2 and a disposable S3 bucket. Repeat the file workflow on Cloudflare staging.

### Pending validation for issue 16

- Rehearse base storage version 3 and migration `0012_notifications.sql` on a copy. Base archives from storage version 2 restore only with the release that captured them.
- With two accounts, check comments, replies, edits, deletes, the mention picker and live updates. Repeat on a restricted base, a base with a data policy and after suspending the mentioned account.
- Check activity after cell edits, undo, bulk updates, imports, automations, AI fields, form submissions and record restore.
- Check the bell, unread count, mark read and deep links across bases. Send a mention email with mail configured and confirm the hourly cap and the opt-out. Review the record dialog and notification list at 390, 768 and 1440 pixels in both themes. Follow [issue 16](../.scratch/modernization/issues/16-record-collaboration.md).

Record results in the linked issue before marking it closed. The [local specification](../.scratch/modernization/spec.md) describes the tracking conventions.

## Delivery order

Phase numbers identify work areas. The visual redesign starts in phase 1, independent of the storage changes. Local tickets live in `.scratch/modernization/issues/`.

| Phase | Deliverable | Acceptance condition |
| --- | --- | --- |
| 0 | Decisions, scope and Bun | A clean checkout uses one lockfile for development, CI and Docker. |
| 1 | Backend contracts and [visual foundation](visual-redesign.md) | An extracted route preserves its contract. A redesigned workspace page works against today's API. |
| 2 | [Identity and permissions](security-model.md) | Removing the last membership leaves a usable account. Administrators can audit their own grants. |
| 3 | Storage and synchronization | Concurrent writes, reconnects, deletion and interrupted recomputations have defined outcomes. |
| 4 | Windowed queries | Web and REST return bounded results. Measure index costs and decide whether one base can meet [scale targets](performance-targets.md). |
| 5 | Frontend data ownership | Metadata, record windows, pending edits and presence update independently. |
| 6 | Grid | Grouping, selection, navigation and clipboard operations work across unloaded windows. |
| 7 | Visual rollout | Apply the approved design across editors, views, dashboards, settings and mobile record workflows. |
| 8 | Enterprise controls | Enforce fine-grained permissions, integration identities and authentication policies across all callers. |
| 9 | Operations | Publish independent artifacts, restore portable backups and assess [failover](deployment-profiles.md). |
| 10 | Release qualification | Publish measured limits per profile. Avoid unsupported capacity and availability claims. |
| 11 | Record collaboration | Comments, mentions, activity and notifications follow current base access on every read and delivery. |

## Backend contracts

Keep one TypeScript package and a modular Hono Worker. Keep `src/shared` independent of browser and Worker implementations. Extract existing routes by domain, starting with workspace reads. Keep request authentication, session write protection, request IDs, rate policies and error translation in middleware. Use Zod at external boundaries. Keep SQL in domain-specific repositories and storage modules. Avoid a generic command bus.

The browser API, public `/api/v1`, MCP, forms, imports, AI and automations call the same authorized operations. Preserve public v1 pagination and error contracts. Introduce machine-readable internal error codes, field details and request IDs with a compatible browser decoder first. Redact secrets in logs. Scope idempotency keys to principal, tenant, operation and payload fingerprint. Reject conflicting reuse. Bound retention and recheck permission on replay.

Keep `BaseStore` as the entry point while extracting schema, records, query, relations, computation, jobs and synchronization. Version D1 and per-base migrations separately. Expand first, backfill with resumable jobs, then remove obsolete fields after compatible readers ship. Keep initial Cloudflare deployment automatic. Preserve useful API contracts and portable data export without maintaining two storage engines.

## Decisions

- Runtime and hosting: [0001](adr/0001-runtime.md), [0002](adr/0002-deployment-profiles.md), [0003](adr/0003-database-ownership.md).
- Data and security: [0004](adr/0004-record-storage.md), [0005](adr/0005-query-engine.md), [0006](adr/0006-authorization.md), [0007](adr/0007-synchronization.md).
- Clients and operations: [0008](adr/0008-frontend-state.md), [0009](adr/0009-background-jobs.md), [0010](adr/0010-backups.md).

## Release evidence

Keep Vitest unit tests and workerd integration tests. Add API contract fixtures, authorization matrices, migration fixtures and browser workflows. Compare visual changes with screenshots and keyboard checks. Run large benchmarks, restore drills, Docker builds for both architectures, Helm upgrades and Cloudflare staging deployments separately. Evaluate Biome before adopting it. Do not combine formatting rewrites with behavior changes.
