# Extract workspace reads as the first domain module

Status: Awaiting user validation
Phase: 1

Capture the current list response and authentication errors. Share membership queries between the account and workspace routes. Keep Hono middleware order, D1 initialization and OpenAPI output intact. Add typed validation at the route boundary, request IDs and compatible error decoding. Cover empty, multiple and unauthorized membership cases. Keep the administrator directory separate.

## Comments

`src/worker/modules/workspaces/` now owns membership reads, access checks and the five workspace GET endpoints. The account and workspace list share a repository. Existing response bodies remain unchanged. Check request IDs, access errors and OpenAPI discovery with `test/worker/workspace-reads.test.ts`. Tests have not been run.
