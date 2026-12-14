# Centralize access to domain operations

Status: Awaiting user validation
Phase: 2
Blocked by: 04

Map legacy roles explicitly. Separate schema edits from record edits and restrict private bases. Apply policy to REST, MCP, shared reads, files and internal mutations. Add scoped expiring tokens, session revocation and permission invalidation. Exercise an access matrix across two workspaces and two restricted bases.

## Comments

Implemented role capabilities, owner-managed private base allowlists, shared discovery and access checks, scoped tokens, session revocation and socket invalidation. See `docs/security-model.md` for the migration and policy details. Review legacy editor and token migration on a D1 backup before release. The new tests in `test/worker/capabilities.test.ts` and the existing integration suites have not been run. Browser checks are pending for role controls, access changes, token scope and session revocation.
