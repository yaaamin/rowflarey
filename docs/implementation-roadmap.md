# Implementation roadmap

This is the approved target for an independent AGPL-3.0-only product. Keep the existing license and attribution. Choose a distinct name and publish our own images, chart and deployment links before an independent release. Preserve existing identifiers until migration is necessary. The [current architecture](architecture.md) and [glossary](../GLOSSARY.md) describe the baseline and terminology.

## Implementation progress

Seven of 15 issues have implementation changes and await user validation. Eight remain planned. No issues have been closed. The next planned work is [08. Windowed queries](../.scratch/modernization/issues/08-windows.md), which depends on issue 06.

| Issue | Phase | Status | Changes or planned work |
| --- | --- | --- | --- |
| [01. Bun](../.scratch/modernization/issues/01-bun.md) | 0 | Awaiting user validation | Switched package scripts, CI and Docker to Bun. Kept Node.js and workerd. |
| [02. Workspace home](../.scratch/modernization/issues/02-workspace-home.md) | 1 | Awaiting user validation | Redesigned navigation and base search. Separated loading, empty, failed and unavailable states. |
| [03. Workspace reads](../.scratch/modernization/issues/03-workspace-contract.md) | 1 | Awaiting user validation | Extracted five Hono read routes and shared membership queries. Added request IDs and error decoding. |
| [04. Identity](../.scratch/modernization/issues/04-identity.md) | 2 | Awaiting user validation | Added the instance directory, audited self-assignment, suspension and WebSocket access renewal. |
| [05. Capabilities](../.scratch/modernization/issues/05-capabilities.md) | 2 | Awaiting user validation | Separated record and schema permissions. Added restricted bases, scoped tokens and session revocation. |
| [06. Revisions](../.scratch/modernization/issues/06-revisions.md) | 3 | Awaiting user validation | Added record revisions, guarded undo, bounded WebSocket replay and 30-day record recovery. |
| [07. Jobs](../.scratch/modernization/issues/07-jobs.md) | 3 | Awaiting user validation | Added resumable bulk updates, computation progress, deferred automation checks and safeguards against duplicate delivery. |
| [08. Queries](../.scratch/modernization/issues/08-windows.md) | 4 | Planned | Bound web and REST results and measure indexing costs. |
| [09. Client](../.scratch/modernization/issues/09-client.md) | 5 | Planned | Separate metadata, record caches, edits and synchronization. |
| [10. Grid](../.scratch/modernization/issues/10-grid.md) | 6 | Planned | Support navigation and selection across unloaded windows. |
| [11. Visual rollout](../.scratch/modernization/issues/11-visual-rollout.md) | 7 | Planned | Extend the reviewed workspace design across product workflows. |
| [12. Enterprise controls](../.scratch/modernization/issues/12-enterprise.md) | 8 | Planned | Add identity providers, groups, service accounts and finer permissions. |
| [13. Storage](../.scratch/modernization/issues/13-storage.md) | 9 | Planned | Support external S3-compatible storage alongside R2. |
| [14. Recovery](../.scratch/modernization/issues/14-recovery.md) | 9 | Planned | Demonstrate portable restoration and safe failover. |
| [15. Release](../.scratch/modernization/issues/15-release.md) | 10 | Planned | Qualify independent artifacts and publish measured limits. |

### Pending validation for issues 01 through 07

- Check a clean `bun install --frozen-lockfile`, then run `bun run typecheck`, `bun run test`, `bun run build` and `bun run build:docker`.
- Review the [workspace redesign](visual-redesign.md) at 390, 768 and 1440 pixels in both themes. Check keyboard navigation and missing workspace access.
- Back up D1 and rehearse migrations `0008_identity.sql` and `0009_capabilities.sql` on a copy. Verify the legacy editor mapping and 90-day token rotation window in the [security model](security-model.md).
- Use separate accounts to check temporary grant expiry, restricted base visibility, suspension and session revocation with a base open. Repeat on Cloudflare and self-hosted workerd.
- Rehearse the per-base storage migration on a copy. Check concurrent edits, stale undo, reconnects, permission changes and recovery of deleted attachments against [issue 06](../.scratch/modernization/issues/06-revisions.md).

- Interrupt a bulk update, change permissions and verify progress after restart. Check stale formulas, export refusal and uncertain HTTP and email delivery against [issue 07](../.scratch/modernization/issues/07-jobs.md).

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
