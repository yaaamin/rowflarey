# Persist record revisions and synchronization events

Status: Awaiting user validation
Phase: 3
Blocked by: 05

Extract write paths behind BaseStore. Version the base schema and resume interrupted migrations. Commit revision, event and change together. Prove unrelated edits merge, same-cell edits conflict and undo cannot overwrite a later edit. Exercise replay after disconnect, expired history and changed authority. Preserve attachment references while a deletion can be restored.

## Implementation

- `src/worker/base/history.ts` handles storage upgrades, record writes, field versions, replay and deleted snapshots. `BaseStore` commits these changes with the record and its computed updates.
- `src/worker/base-do.ts` checks current socket access before replay. `src/worker/index.ts` returns structured HTTP 409 conflicts. The browser sends the revision with edits and guards undo and redo in `src/web/base/client.ts`.
- `test/worker/revisions.test.ts` covers interrupted upgrades, conflicting writes, rollback, deletion recovery, replay and revoked sessions. The [architecture](../../../docs/architecture.md) describes retention and compatibility for legacy writers.

## Pending user checks

No checks have run for this issue.

1. Run `bun run typecheck`, `bun run test:worker test/worker/revisions.test.ts` and `bun run test`.
2. Back up a populated base. Rehearse the upgrade on a copy. Restart after one table upgrades and confirm existing values survive.
3. Open the same record in two browsers. Edit different fields and then the same field. Check the conflict message and verify undo cannot replace the later edit. Repeat with delete, restore and move.
4. Disconnect one browser. Edit linked records, reconnect and check the affected views. Repeat after 1,025 writes, a role change and session revocation on both deployment profiles.
5. Delete a record with attachments. Rehearse the storage sweep during the 30-day recovery period. Restore the record and open its attachments.
