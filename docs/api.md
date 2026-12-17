---
title: REST API
description: Read and write records over HTTP with personal access tokens. Modeled on the Airtable Web API so existing scripts port with small changes.
order: 30
---

# REST API

The REST API lives under `/api/v1` on your Rowflare instance. It is modeled on the Airtable Web API: the same record shape (`id`, `createdTime`, `fields`), field names as keys, `typecast`, `filterByFormula`, `sort`, `view`, `pageSize` and `offset`.

Open **`/scalar`** on your Rowflare instance for the interactive Scalar API reference. It has two modes:

- **Generic API reference:** the public **`/openapi.json`** preserves the REST schemas from `docs/openapi.json` and discovers registered application/MCP routes, including hosting extensions. Discovered routes are still discovery-only: their request/response schemas are not yet documented.
- **Live base reference:** use your browser session (automatic when signed in), or connect a personal access token from **Settings → API tokens**, then choose a **Base**. Scalar shows the actual tables, fields, select choices, linked-table identities, typed request bodies, and response schemas for that base. Read-only callers see read operations only. Record writers also see writes. Computed fields appear in responses, not writable bodies.

Use **Field keys → IDs** for ID-keyed examples and response schemas. Request bodies always accept field names or IDs; the `returnFieldsByFieldId` query flag controls response keys. Duplicate field names automatically use IDs for that table. Choose **Refresh** after changing tables, fields, choices, or permissions. Links such as `/scalar?base=appExample&fieldKeys=ids` select a base but never bypass authentication.

Tokens entered in the wrapper are kept in memory only and cleared from the input after connecting. Use **Use browser session** to stop using the token. The wrapper authenticates both schema discovery and Try It requests; session-authenticated writes receive `x-rf: 1` automatically. Credentials are not embedded in downloaded documents or persisted by Scalar. Copied code snippets still need your own credentials. **Try It writes are real**—use a disposable base for experiments.

Scalar's pinned browser bundle loads from jsDelivr (internet access is required); requests go directly to your instance, without a Scalar proxy. The page shell and generic reference are public; live metadata requires access to the selected base, and every underlying endpoint still enforces normal permissions. WebSocket upgrades cannot be tried as ordinary HTTP requests. Concrete table URLs in the live reference use the existing parameterized REST handlers, not new per-table API routes.

The standalone REST OpenAPI 3.1 description is also at [rowflare.com/openapi.json](https://rowflare.com/openapi.json).

## Authentication

Create a personal access token in **Settings, API tokens**. Send it as a bearer token:

```sh
curl -H "Authorization: Bearer $ROWFLARE_TOKEN" https://rowflare.example.com/api/v1/bases
```

Choose a workspace, optionally one base, an access level and a lifetime of 1 to 365 days. `read` allows reads. `write` adds record changes. `schema` adds schema changes, sharing and automation management. The owner's current permanent role and private base access still apply. Temporary session grants do not apply. Tokens are stored hashed. You see the value once. Delete a token to revoke it.

Personal access tokens cannot sign in, manage passkeys or change account settings. Passkey endpoints under `/api/auth/passkeys` are for the browser app only. See the [security model](security-model.md#passkeys).

Existing tokens expire 90 days after migration `0009`. Rotate them before that deadline. See the [security model](security-model.md) for migration and role details.

## Bases and schema

`GET /api/v1/bases`

```json
{ "bases": [{ "id": "appXXXXXXXXXXXXXXXX", "name": "Project tracker", "permissionLevel": "edit" }] }
```

`GET /api/v1/bases/{baseId}/tables` returns every table with its fields (`id`, `name`, `type`, `options`) and views.

`GET /api/bases/{baseId}/openapi.json?fieldKeys=names` returns an authenticated OpenAPI 3.1 document specialized to that base's live schema. Use `fieldKeys=ids` for field-ID keys (default: `names`). This endpoint, base discovery, and table metadata send `Cache-Control: private, no-store`. No record contents or credentials are used to generate the document; examples are synthetic. Unknown computed result types remain open rather than being guessed.

```sh
curl -H "Authorization: Bearer $ROWFLARE_TOKEN" \
  "https://rowflare.example.com/api/bases/$BASE/openapi.json?fieldKeys=ids" \
  -o base-openapi.json
```

Downloaded live documents contain private schema metadata such as table names and choices. Share them only with intended recipients.

## Records

Tables can be addressed by id (`tbl...`) or by name (URL-encoded). Record ids are integers.

### List records

`GET /api/v1/{baseId}/{table}`

| Parameter | Meaning |
| --- | --- |
| `pageSize` | 1 to 100, default 100 |
| `offset` | Value of `offset` from the previous page |
| `maxRecords` | Stop after this many records |
| `view` | View id or name: applies its filters and sorts |
| `sort[0][field]`, `sort[0][direction]` | Sort by field name or id, `asc` or `desc`; add `sort[1]...` for more |
| `filterByFormula` | A formula; records where it is truthy are returned |
| `fields[]` | Only return these fields (repeatable) |
| `returnFieldsByFieldId` | `true` to key fields by id instead of name |

```sh
curl -G -H "Authorization: Bearer $ROWFLARE_TOKEN" \
  "https://rowflare.example.com/api/v1/$BASE/Tasks" \
  --data-urlencode 'filterByFormula=AND({Status} = "Done", {Estimate} > 5)' \
  --data-urlencode 'sort[0][field]=Due' --data-urlencode 'pageSize=50'
```

```json
{
  "records": [
    { "id": 17, "createdTime": "2026-10-13T01:57:43.000Z", "fields": { "Name": "Ship landing page", "Status": "Done", "Estimate": 8 } }
  ],
  "offset": "50"
}
```

### Get one record

`GET /api/v1/{baseId}/{table}/{recordId}`

### Explain a path lookup result

`GET /api/v1/{baseId}/{table}/{recordId}/paths?fieldId={field}&target={targetRecordId}` returns one shortest chain of linked records from the record to `target`, which must be among the record's values in the path lookup field `field` (id or name). Each hop after the first names the link field it went through (`via`):

```json
{ "path": [
  { "table": "tblEmails", "id": 1, "title": "alice@x.com" },
  { "table": "tblGitHub", "id": 4, "title": "alice-dev", "via": "GitHub" },
  { "table": "tblAccounts", "id": 9, "title": "alice123", "via": "Accounts" }
] }
```

A hop reached through a value match (a text field set to match a field of another table) also has `"match": true`, and `via` names the matching field.

404 when `target` is not among the record's results.

### Create records

`POST /api/v1/{baseId}/{table}` with up to 1,000 records:

```json
{ "records": [{ "fields": { "Name": "From the API", "Status": "Review", "Project": ["Website relaunch"] } }], "typecast": true }
```

A body of `{ "fields": {...} }` creates one record and returns it directly.

### Update records

`PATCH /api/v1/{baseId}/{table}` with `{ "records": [{ "id": 17, "fields": {...} }] }`, or `PATCH /api/v1/{baseId}/{table}/{recordId}` with `{ "fields": {...} }`. Fields you leave out are unchanged. `PUT` works the same but clears every writable field you leave out.

### Delete records

`DELETE /api/v1/{baseId}/{table}?records[]=17&records[]=18` or `DELETE /api/v1/{baseId}/{table}/{recordId}`.

## Cell values

| Field type | Read | Write |
| --- | --- | --- |
| Single line text, long text, email, URL, phone | string | string |
| Number | number | number, or a numeric string with `typecast` |
| Checkbox | `true` or absent | boolean |
| Date | `"2026-10-13"` or an ISO datetime when the field includes time | ISO string; with `typecast`, common formats like `10/13/2026` |
| Single select | option name | option name; with `typecast`, unknown names create the option |
| Multiple select | array of option names | array of names (or a comma-separated string with `typecast`) |
| Link to another record | array of record ids | array of record ids; with `typecast`, primary field values, and unknown values create linked records |
| Attachment | array of `{ id, filename, size, type, url }` | upload in the app; the API does not accept files yet |
| User | `{ id, email, name }` (array when multiple) | user id or email of a workspace member |
| Lookup, rollup, formula, created time, last modified time, autonumber | computed value | read-only: writing returns 422 |
| Path lookup | array of record ids of its target table, at most 100, sorted by id | read-only: writing returns 422 |

Empty cells are omitted from `fields`, as in Airtable.

Path lookup fields are computed when records are read, so formulas (`filterByFormula` included), lookups, rollups and sorts cannot use them. A cell lists at most 100 records; when it holds more, or a limit cut the search short, the record carries `"paths": { "<field>": { "total": 250 } }` (with `"incomplete": true` for a cut search). To list the records whose path lookup is empty or not empty, use a view filtered by "is empty" or "is not empty" (`view=`), or `query_records` over MCP.

A text, email, URL or phone field set to match a field of another table keeps its own value as a string. Records that have one carry the ids of the other table's records with the same value (compared without case or surrounding spaces), at most 100: `"matches": { "<field>": [12, 40] }`. Fields with no matching record are left out.

## Automations

Automation management requires creator, admin or owner access and a browser session or a token with the schema level. Definitions are stored with table and field ids; see [the MCP tools](mcp.md#automations) to create them by name.

| Route | What it does |
| --- | --- |
| `GET /api/bases/:base/automations` | The automations, each with its last run, and `usage: { used, limit }` for this month |
| `POST /api/bases/:base/automations` | One operation: `{ "op": "create", "name", "config", "enabled"? }`, `{ "op": "update", "id", "name"?, "config"? }`, `{ "op": "delete", "id" }`, `{ "op": "setEnabled", "id", "enabled" }` or `{ "op": "regenerateWebhook", "id" }` |
| `GET /api/bases/:base/automations/:id/runs` | Runs, newest first, 50 per page; `?status=failed` filters, `?before=<run id>` pages |
| `POST /api/bases/:base/automations/:id/test` | Runs the automation once with `{ "recordId" }` or a sample `{ "body" }`; writes are real, other automations are not triggered, the run does not count toward the monthly limit |
| `POST /api/bases/:base/automations/:id/run` | Runs a button automation for `{ "recordId" }` and answers with `{ id, status, error }`; viewers may call it when the automation allows them |
| `POST /api/bases/:base/runs/:runId/retry` | Queues a failed run again with the automation as it is now (so a fixed step applies); it resumes at the step that failed |

### Webhooks

An automation with the trigger "When a webhook is called" gets a URL with a secret token: `POST /api/hooks/:baseId/:token`. The token is the credential, so no session or API token is needed, and regenerating it from the automation's menu stops the old URL.

- The body may be JSON or a form (`application/x-www-form-urlencoded`), up to 256 KB. Steps read it as `{{trigger.body.<path>}}`.
- The answer is `202 { "runId": 42 }` right away; the run happens in the background and shows in the run log. Once a run has succeeded, the log keeps the first 8 KB of a larger body.
- 400 for a body that is not valid JSON, 404 for an unknown token or a switched off automation, 413 for a body over 256 KB, 429 after 60 calls in a minute for one base.

```sh
curl -X POST https://rowflare.example.com/api/hooks/appXXXXXXXX/TOKEN \
  -H "Content-Type: application/json" \
  -d '{"name": "Ada Lovelace", "email": "ada@example.com"}'
```

## AI fields

An AI field is a text, long text, single select, multiple select, number, date or checkbox field with `options.ai` (`serviceId`, `model`, `prompt` with field ids in braces such as `{fldXXXX}`, `imageFieldIds`, `autoUpdate`). Records return its values like any other field of that type. These routes take a session or a personal access token:

| Route | What it does |
| --- | --- |
| `GET /api/bases/:base/ai-services` | The workspace's AI services: `{ id, name, kind, model, keyRejected, calls }`, never keys |
| `GET /api/bases/:base/tables/:table/ai/:field` | Progress and problems: `{ queued, done, total, missing, broken, errors: [{ rowId, error }] }` (first 100 errors) |
| `POST /api/bases/:base/tables/:table/ai/:field/generate` | `{ "rowIds": [...] }` (at most 5,000), `{ "missingOnly": true }` (records never generated and still empty), or `{}` for the whole column; answers `{ queued }` right away and generates in the background |
| `POST /api/bases/:base/tables/:table/ai/:field/stop` | Removes the field's queued cells; answers of calls already running are dropped |
| `POST /api/bases/:base/ai/preview` | `{ tableId, rowId, field: { type, options } }`: runs a field as it would be saved on one record and returns `{ answer, value, error?, prompt, cut }` without writing; counts as one call |

Services themselves are managed in the web app (`/api/workspaces/:ws/ai-services`, owners only).

## Errors

Errors return JSON `{ "error": "message" }` with status 400 (bad request), 401 (missing or bad token), 403 (no permission), 404 (unknown base, table or record), 402 (a plan limit was reached, with a `limit` object; see below) or 422 (invalid field or value).

## Plan limits

Self-hosted instances have no plan limits apart from `AUTOMATION_MONTHLY_RUNS` and `AI_WORKERS_MONTHLY_CALLS`. A hosted edition can set limits per workspace (bases, records per base, attachment storage, automation runs and Workers AI calls per month). A write that would go over one fails as a whole with status 402:

```json
{ "error": "This plan allows 1,000 records per base; 12 more can be added", "limit": { "key": "records", "limit": 1000, "upgradeUrl": "https://..." } }
```

`key` is one of `bases`, `records`, `attachments`, `automationRuns`, `workersAiCalls`. New linked records created by `typecast` count as records. Limits never delete or hide data: over a lowered limit, records stay readable and editable, and deleting records frees room at once. Automation runs over the limit do not fail a request; they are recorded as skipped.

The app's own API (session cookie) has `GET /api/workspaces/{workspaceId}/usage`, which returns the plan and the usage against each limit (`limit` is null when there is none):

```json
{ "plan": { "name": "Self-hosted", "paid": true }, "usage": [{ "key": "bases", "label": "Bases", "used": 4, "limit": null }, { "key": "automationRuns", "label": "Automation runs this month in the busiest base", "used": 120, "limit": 10000 }] }
```

## Comments, activity and notifications

These app routes need a browser session and are not part of the bearer-token record API. Tokens and service accounts get 403. Write requests require `x-rf: 1`. Base routes need read access to the base, so viewers can comment. See the [security model](security-model.md#record-comments-activity-and-notifications) for who can be mentioned and what is kept.

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /api/bases/{baseId}/records/{tableId}/{recordId}/comments` | `?before={commentId}` for older comments | `{ "comments": [...], "next": id or null, "total" }`. Up to 100 comments per page, oldest first within the page. |
| `POST /api/bases/{baseId}/records/{tableId}/{recordId}/comments` | `{ "body", "parentId"? }` | 201 with `{ "comment" }`. The body is plain text of 1 to 10,000 characters. Write a mention as `@[userId]`. A reply to a reply joins the first comment's thread. |
| `PATCH /api/bases/{baseId}/comments/{commentId}` | `{ "body" }` | `{ "comment" }`. Author only. Notifies only people the edit newly mentions. |
| `DELETE /api/bases/{baseId}/comments/{commentId}` | none | `{ "comment" }` marked `deleted`. Author, workspace admin or owner. |
| `GET /api/bases/{baseId}/mentionable` | `?q=` name or email | `{ "people": [{ "id", "name", "email" }] }`, up to 20 people who can open the base. |
| `GET /api/bases/{baseId}/records/{tableId}/{recordId}/activity` | `?before={entryId}` | `{ "entries": [...], "next" }`, newest first, 50 per page. Each entry has `kind` (`create`, `restore`, `update` or `delete`), `source` (`user`, `undo`, `bulk`, `import`, `automation`, `ai`, `service`, `form` or `system`), the actor, the time and, for updates, `fields` with `{ "from", "to" }` per field ID. |
| `GET /api/notifications` | `?unread=1`, `?before={createdAt}` | `{ "notifications": [...], "next", "unread" }`, newest first, 50 per page. |
| `GET /api/notifications/count` | none | `{ "unread" }` |
| `POST /api/notifications/read` | `{ "ids": [...] }`, `{ "all": true }` or `{ "baseId", "tableId", "rowId" }` | `{ "unread" }` |
| `GET /api/notifications/settings` | none | `{ "emailMentions", "emailAvailable", "emailVerified" }` |
| `PUT /api/notifications/settings` | `{ "emailMentions": true or false }` | `{ "emailMentions" }` |

Record writes through `POST /api/bases/{baseId}/rows` accept `"reason": "undo"`. It only labels the change in activity. The base WebSocket sends `{ "type": "comments", "tableId", "rowId" }` when a record's comments change. It sends `{ "type": "notification" }` only to a mentioned person's own sockets.

## Account routes

Used by the app's login pages (JSON bodies; they need no token):

| Route | Body | Answer |
| --- | --- | --- |
| `POST /api/auth/forgot` | `{ "email" }` | Always `{ "ok": true }`; mails a reset link when the account exists. 400 "Email is not set up on this instance" without account emails. |
| `POST /api/auth/reset` | `{ "token", "password" }` | Sets the password (8 characters or more), ends the account's other sessions and signs this browser in. 400 for an unknown, used or expired link. |
| `POST /api/auth/verify` | `{ "token" }` | Confirms the email address. |
| `POST /api/auth/verify/resend` | none (signed in) | Mails a new confirmation link; 429 after 5 emails to the address in an hour. |

`GET /api/auth/me` returns `user.emailVerified` and `user.instanceAdmin` (a browser-session capability for navigation). Public `GET /api/config` returns `accountMail`, `setupRequired`, `setupConfigured`, and the effective `signupOpen` flag.

## Instance setup and settings

These are Rowflare app and operator routes, not part of the bearer-token record API. POST and PATCH requests below require `x-rf: 1`.

| Route | Authorization | Body or response |
| --- | --- | --- |
| `POST /api/setup` | One-time `INSTANCE_SETUP_CODE` | Send `{ "name", "email", "password", "workspaceName", "code" }`. Returns 201 with `{ "workspaceId" }` and a session cookie. Returns 409 if already claimed. |
| `POST /api/setup/adopt` | One-time `INSTANCE_ADOPTION_CODE` | Send `{ "email", "code" }` for an existing account. Grants instance admin without issuing a session. See [operator adoption](self-hosting.md#adopt-or-recover-instance-admin-access). |
| `GET /api/admin/instance/settings` | Instance-admin browser session | Returns `{ "signupPolicy" }`. |
| `PATCH /api/admin/instance/settings` | Instance-admin browser session | Send `{ "signupPolicy": "invite_only" }` or `{ "signupPolicy": "open" }`. Returns the saved value and records the change in D1. |

## Limits

- Up to 1,000 records per write request, 100 per page when listing.
- `filterByFormula` is evaluated over the whole table (or view), so it reads every row: fine for tens of thousands of rows, but prefer a view with filters for frequent queries on large tables.
- Every request is handled by the base's Durable Object, which processes requests one at a time; a single base comfortably handles hundreds of requests per second for small writes.
