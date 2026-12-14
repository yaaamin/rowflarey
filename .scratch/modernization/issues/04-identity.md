# Separate accounts and workspace grants

Status: Awaiting user validation
Phase: 2
Blocked by: 03

Implement the [security model](../../../docs/security-model.md). Cover last-membership removal, no replacement workspace, account suspension and permission revocation on open connections. Add the instance-wide directory and audited self-assignment with no owner approval. Demonstrate expiry, denial when audit persistence fails and protection of the last owner. Confirm directory access alone never reveals records.

## Comments

Migration `0008_identity.sql` adds the session grant, suspension and audit data. `Settings > Directory` lists workspace metadata, members, accounts and recent actions. Temporary grants are session-specific. Permanent owner membership is required for ownership continuity. Review the grant, suspension, access history and socket workflows described in `docs/security-model.md`.

New coverage is in `test/worker/identity.test.ts`. The existing `test/worker/workspace-reads.test.ts` also covers removal of the final membership. User validation is pending for migration, password and email-code reauthentication, open socket revocation in both deployment profiles and UI behavior.
