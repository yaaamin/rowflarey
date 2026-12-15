# Enforce policies across human and service identities

Status: Awaiting user validation
Phase: 8
Blocked by: 05, 07

Stage OpenID Connect, strong authentication, groups, custom roles, service accounts and explicit automation identities. Add table and field restrictions before record policies. Confirm restricted values cannot be inferred through derived data, links, summaries, search, AI, public shares, replay or exports. Demonstrate credential rotation and redacted audit history.

## Stage 1. REST service accounts

Migration `0010_service_accounts.sql` and the [owner API](../../../docs/security-model.md#rest-service-accounts) add a workspace identity with one base and one expiring credential. The Worker checks the current credential and base restriction on each REST request. D1 records creation, rotation and revocation in the mutation batch.

Pending user validation: rehearse migration on a copy and run `test/worker/service-accounts.test.ts` alongside the capability and identity suites. Check that temporary owners cannot issue credentials, that removing the creator does not remove the service account and that an audit insertion failure rolls back rotation. No validation has run for this stage.

## Stages 2–4. Strong sign-in, reader roles and automation identities

Migration `0011_enterprise.sql` adds [OIDC with provider MFA](../../../docs/self-hosting.md#openid-connect-with-mfa), identity links, session and token provenance, per-base groups, approved automation versions and policy events. [Data policies](../../../docs/security-model.md#enterprise-data-policies) use a separate read-only projection for table, field and record grants. No custom write roles or dynamic row predicates are included.

## Pending validation

1. Back up D1 and rehearse migrations 0010 and 0011 on a copy. Run `bun run test:worker test/worker/enterprise.test.ts test/worker/oidc.test.ts test/worker/service-accounts.test.ts test/worker/capabilities.test.ts test/worker/identity.test.ts test/worker/automation-engine.test.ts`.
2. Test the real issuer in Cloudflare staging and Docker. Check initial linking, invitations, provider MFA, fresh directory authentication, logout, suspension and personal token replacement. Confirm that local sign-in still works in a separate unconfigured deployment.
3. Compare owner and limited-reader results using distinct sample values in private rows and fields. Check links, derived fields, summaries, search, files, AI, shares, forms, exports, REST, MCP and replay. Change groups, membership, schema and base allowlists with a browser open. Record refresh and disconnect delays.
4. Change approval while an automation is queued and between steps. Check retries, imports and bulk operations after permission changes. Review audit contents, stale saves and rollback on failed audit writes.

No checks or live provider trials have run. Record evidence here before closing.
