# Schema-aware Scalar API reference plan

Status: live-table implementation delivered; remaining acceptance checks are left to the user.

## Implementation progress

- [x] Pure live-schema generator in `src/worker/api-docs-schema.ts`: concrete table paths, stable component/operation IDs, writable/readable field types, single/batch bodies, query choices, examples, duplicate-name ID fallback, and viewer-only read operations.
- [x] Authenticated `/api/bases/:base/openapi.json?fieldKeys=names|ids` endpoint using `baseAccess` and one `schema()` call. Private metadata endpoints send `private, no-store`, including authorization errors.
- [x] Scalar wrapper in `src/worker/api-docs-ui.ts`: base picker, session/token connection, field-key mode, deep links, refresh, and stale-document clearing. Tokens remain outside Scalar configuration/storage and are injected only into same-origin requests.
- [x] Verified Scalar's documented `content`, `customFetch`, `persistAuth`, and instance `destroy()` APIs; pinned the browser bundle to `1.87.1`.
- [x] Generator and Worker contract tests cover actual REST serialization, permissions, revoked tokens, cross-workspace isolation, schema refresh, and names/IDs mode.
- [x] DOM tests for the wrapper: session/token switching, same-origin credential injection, CSRF, stale fetch suppression, permission loss, empty bases, and untrusted base names.
- [x] Updated `docs/api.md` with live-reference usage, private document export, authentication, field-key modes, and real-write warnings.
- [x] Before the user's testing-policy change: TypeScript check passed; 462 unit tests and 327 Worker tests passed. Vitest reported a process-close timeout after successful completion; the Worker run also emitted existing SDK sourcemap/alarm shutdown warnings.
- [x] Before that policy change: Redocly validated a generated OpenAPI 3.1 fixture. Headless Chrome loaded the pinned Scalar bundle, rendered a synthetic live table, generated a typed POST body without its computed field, and sent it to the correct same-instance URL with `x-rf: 1`.
- [ ] User acceptance: real deployed/session/token browser flows, ID-keyed Try It responses, repeated `fields[]`/sort query serialization, and CRUD in a disposable base. The Chrome check above used a synthetic HTTP backend; actual REST CRUD was covered by Worker integration tests, not an end-to-end browser-to-Worker run.

### Testing ownership

The user has requested that agents do not execute further tests or validation. This is recorded in root `AGENTS.md`. No more tests, browser checks, typechecks, linting, or builds should be run unless explicitly requested. Test changes may still be authored. All remaining acceptance checks belong to the user.

Suggested user checks:

```sh
bun run typecheck
bun run test:unit
bun run test:worker
```

Then open `/scalar`, connect a session/token, choose a base, inspect a create/update body, toggle field IDs, and use a disposable base for Try It writes. Also verify viewer-only docs and schema refresh after a field/table rename.

### Normalization findings / deliberate adjustments

- Numeric text and common date formats are normalized even without `typecast`; the schemas describe this rather than copying the generic docs' stricter claim.
- Select names/IDs are accepted; unknown options can be created with `typecast`. Strict single-select schemas expose current choices; typecast schemas permit new names. Multi-select also accepts comma-separated names, with unknown choices ignored without typecast.
- REST attachment writes currently accept existing internal attachment metadata (`key`, `id`, `name`, `size`, `type`). They do not upload files or import URLs. This is documented, not changed.
- Formula/rollup numeric and boolean results can also be error strings; unknown computed result types are left open rather than guessed.
- Duplicate field names trigger a per-table fallback to IDs, with an explicit warning and `returnFieldsByFieldId=true` default.
- Discovered application/MCP routes remain in generic mode. Explicit contracts for those routes are a separate follow-up, not silently inferred from Hono registration.

## Goal

Make Scalar show the signed-in user's actual bases and tables, with the actual field names and typed request bodies and responses for each table—not just `{baseId}`, `{table}`, and `fields: { ... }`.

Generate the reference from live schema metadata. Do not hard-code the current tables or inspect record contents to infer types.

## Current behavior and gaps

- `src/worker/api-docs.ts` combines the static `docs/openapi.json` REST description with discovered Hono routes.
- `/scalar` loads the public `/openapi.json`; both are registered before `/api/*` authentication in `src/worker/index.ts`.
- The REST reference has generic parameterized record routes. It cannot show which tables exist or the fields accepted by a particular table.
- Other discovered application routes generally have no request or response schemas at all.
- The required metadata already exists: `GET /api/v1/bases`, `GET /api/v1/bases/:base/tables`, and the Base DO's `schema()` method.
- `src/worker/records.ts` defines the REST wire format. Internal `Row.cells` types must not be used directly as REST response types.

These are two separate documentation problems: live table specialization and missing application-route contracts. Implement table specialization first; do not imply that route discovery alone solves either one.

## 1. Keep public docs; add private schema discovery

Keep `/openapi.json` public, generic, and database-independent for backwards compatibility.

Add an authenticated endpoint:

```text
GET /api/bases/:base/openapi.json?fieldKeys=names|ids
```

- Place it under the existing `/api/*` authentication middleware.
- Call `baseAccess(c, baseId, "read")` before retrieving schema metadata.
- Use `schema()` once for the selected base; do not read rows or enumerate every base's DO on page load.
- Default `fieldKeys` to `names`; reject unsupported values. This selects documentation schemas, not a new record API feature.
- Use existing authenticated `GET /api/v1/bases` for the base picker.
- Return `Cache-Control: private, no-store` for metadata and personalized documents. Initially do not add shared caching or ETags.
- Return the existing 401/404 behavior for missing credentials or inaccessible bases. Never expose another workspace's base names, table names, field names, choices, or descriptions.
- Keep ordinary endpoint authorization authoritative. Documentation access does not grant write access.

Use a pure generator in a new `src/worker/api-docs-schema.ts`, separate from request authentication and database access. Inputs should be the authorized base identity, schema, effective write permission, and field-key mode. Return a fresh OpenAPI document without mutating the generic document.

## 2. Add a base picker to `/scalar`

Retain the generic reference as an available mode. Add a small wrapper around Scalar with:

- A base selector showing only bases returned for the current credentials.
- A names/field-IDs switch.
- A refresh action to reload metadata after schema changes.
- Clear loading, empty, expired-session, and permission-error states.
- Optional `?base=<id>&fieldKeys=ids` deep links; these identifiers are not credentials and still require authorization.

Support the existing app session first, and explicitly support a personal access token for users opening Scalar without a session:

1. Load the generic reference without credentials.
2. Use the session or an explicit token input to fetch accessible bases and the selected private document.
3. Pass the fetched document to Scalar and configure Try It with the same chosen authentication mode.
4. On credential changes, clear the previous base list, document, and selected base before loading new metadata.

Do not assume that entering a bearer token in Scalar automatically authenticates its OpenAPI document fetch. Use explicit authenticated fetches and verify the chosen Scalar initialization API during implementation.

Keep tokens in memory only—not query strings, generated documents, local storage, examples, or logs. For session-authenticated write examples/Try It, send `x-rf: 1`; bearer-token writes do not require that header. Never embed the session cookie in the spec.

Render metadata as untrusted content: use text/JSON-safe APIs, not interpolated HTML or inline script strings. Keep same-instance requests and `proxyUrl: ""`.

## 3. Generate concrete routes for each table

For every table in the selected base, generate documented paths using stable base/table IDs, for example:

```text
GET, POST, PATCH, PUT, DELETE /api/v1/appExample/tblTasks
GET, PATCH, PUT, DELETE       /api/v1/appExample/tblTasks/{recordId}
GET                           /api/v1/appExample/tblTasks/{recordId}/paths
```

These are concrete representations of the existing parameterized handlers, not new runtime endpoints.

- Group operations with table tags, using the real table name and ID. Use the base name in the document title.
- Derive unique operation IDs and component keys from stable IDs, not display names.
- Show table/field IDs, descriptions, primary-field identity, and linked-table identity where relevant.
- Use IDs in paths so renaming tables does not invalidate examples. Explain that the API also accepts encoded table names.
- Include only read operations for viewers; include mutation operations for editors and owners. State that actual permissions are checked on every request.
- Start from the existing REST contracts, replacing generic field schemas and path parameters deliberately. Do not mix generic and concrete record paths in the selected-base document.
- Keep discovery-only application/MCP routes in generic mode to avoid burying table operations in unrelated endpoints.

## 4. Generate separate writable and readable schemas

For each table, generate components for writable fields, returned fields, a record, a record page, single/batch create bodies, and single/batch update bodies.

Follow `outValue`, `toRecord`, `inCells`, and the actual cell normalization/validation implementation. Audit normalization before finalizing input unions, nullability, and typecast behavior.

| Field type | Returned schema | Writable schema / notes |
| --- | --- | --- |
| text, longText, email, url, phone | string | string; only add format validation if the API enforces it |
| number | number | number; document supported numeric-string conversion with `typecast` |
| checkbox | boolean | boolean |
| date | string | date/date-time based on `includeTime`; document supported typecast formats |
| singleSelect | string with current choice names | existing choice names normally; arbitrary names can be added with `typecast` |
| multiSelect | array of choice names | array of names; document supported typecast alternatives |
| link | array of numeric record IDs | supported ID inputs; primary-value strings with `typecast`; identify linked table |
| user | user object or array, based on `multiple` | accepted member IDs/emails and supported object forms; verify normalization |
| attachment | array of `{ id, filename, size, type, url }` | no upload capability should be invented; audit current write behavior separately |
| createdTime, modifiedTime | date-time string | computed; exclude from write schemas |
| autonumber | number | computed; exclude from write schemas |
| lookup, rollup, formula | schema inferred only from reliable result metadata | computed; exclude from write schemas |
| pathLookup | array of numeric record IDs | computed; exclude from write schemas |
| button | verify actual serialized value | computed; exclude from write schemas |

Additional rules:

- Use `COMPUTED_TYPES` as the source for computed-field exclusion.
- Return only known writable property names in request schemas; reject unknown keys in the documented contract, as `inCells` does.
- Do not mark every field required: omitted cells are valid on create/PATCH, and empty returned cells are omitted. Form-view required settings are not REST requirements.
- Document PUT's clearing of omitted writable fields, and explicitly model accepted null/clear values after verifying normalization.
- Use truthful fallback schemas for computed values with unknown or heterogeneous results; do not label every formula/lookup as a string.
- Do not apply closed select enums to typecast requests that permit new choices. Use separately labeled strict/typecast body alternatives where needed.
- In names mode, document field-ID aliases; in IDs mode, show concrete field IDs and retain display names in descriptions. Detect duplicate field names and recommend IDs mode rather than silently overwriting schema properties.
- For IDs mode, include `returnFieldsByFieldId=true` in Try It defaults/examples. Explain that field-key mode changes documentation, while the actual response flag controls serialization.
- Include optional `paths` and `matches` metadata in record responses, keyed consistently with returned fields.

## 5. Fully describe table operation inputs

Show the actual accepted body shapes, not an untyped object:

- POST single: `{ fields: <table writable fields>, typecast?: boolean }`, returning a record.
- POST batch: `{ records: [{ fields: <table writable fields> }], typecast?: boolean }`, returning `{ records: [...] }`.
- PATCH/PUT single: `{ fields: <table writable fields>, typecast?: boolean }`.
- PATCH/PUT batch: `{ records: [{ id, fields: <table writable fields> }], typecast?: boolean }`.
- DELETE batch: `records[]` query values; DELETE single: `recordId` path parameter.
- List: `pageSize`, `offset`, `maxRecords`, `view`, `fields[]`, `sort[n][field]`, `sort[n][direction]`, `filterByFormula`, and `returnFieldsByFieldId`.
- Path explanation: actual path-lookup field choices and required numeric `target`; document the accepted `field`/`fieldId` aliases.

Use table-specific field/view choices for query parameters. Preserve exact bracketed query serialization; test Scalar's emitted requests rather than assuming it serializes nested sort parameters correctly.

Retain existing limits (100 rows/page, 1–1,000 records/write), response envelopes, and error contracts. Use synthetic type-correct examples based on schema metadata, never real rows or workspace member email addresses. Generated write examples must not run automatically.

## 6. Tests and acceptance criteria

Extend `test/unit/api-docs.test.ts` and `test/worker/api-docs.test.ts`; add focused generator tests.

- Public docs remain accessible without a DB/session and contain no live metadata.
- Private specs require authentication; cross-workspace access fails without leaking schema.
- Viewer specs omit writes; editor/owner specs include them; runtime writes still enforce roles.
- Concrete table paths, stable operation IDs, valid references, and unique component keys are generated.
- All `FieldType` variants have explicit mapping coverage; computed fields never appear in writable objects.
- Single/batch bodies and responses match actual handlers; batch bounds and PUT behavior are documented.
- Names/IDs modes, response flags, field filtering, duplicate names, Unicode, punctuation, and renamed tables work.
- A schema change is visible after refresh without a deploy.
- Empty bases, deleted bases, revoked tokens, and lost permissions clear stale private content.
- Validate generated OpenAPI 3.1 documents and resolve every `$ref`.
- Browser smoke test: choose an actual base/table, see its fields in a POST body, and list/create/update/delete a synthetic record in a disposable test base.
- Verify session CSRF headers, bearer auth, bracketed queries, and no third-party request proxy in Try It.
- Check untrusted names/descriptions cannot inject HTML/scripts; credentials never appear in downloaded JSON or URLs.

## 7. Delivery sequence

1. Implement/test pure field and table schema generation against REST serialization and normalization.
2. Add the authenticated base-specific OpenAPI endpoint and isolation tests.
3. Add the Scalar wrapper, base picker, field-key switch, authentication flow, and refresh.
4. Validate generated specs and run the end-to-end Try It smoke test.
5. Update `docs/api.md` to distinguish generic public docs from private live-table docs.
6. Separately add explicit contracts for currently discovery-only application routes, starting with base/table/field schema operations. Typed record bodies do not automatically document account, automation, AI, or hosting routes.

## Definition of done

Opening `/scalar`, authenticating, and selecting a base shows its real table names. Selecting a table's create/update operation shows its actual writable fields with correct types and choices; responses include its readable/computed fields. Try It targets the existing table endpoint with the selected credentials, and no other user's metadata is exposed.
