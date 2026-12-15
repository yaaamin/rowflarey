---
title: Architecture
description: How Rowflare stores a base in one SQLite-backed Durable Object, keeps lookups, rollups and formulas up to date, and pushes changes to every open browser.
order: 40
---

# Architecture

This page describes the current implementation. See the [roadmap](implementation-roadmap.md) for the approved changes and [performance targets](performance-targets.md) for unverified goals.

Rowflare is one Cloudflare Worker plus one Durable Object class.

```
browser ──HTTP──▶ Worker (auth, routing, REST API, assets) ──RPC──▶ Base Durable Object (one per base)
   ▲                         │                                         │  SQLite: tables, fields, views, rows
   └────── WebSocket ────────┴─────────────────────────────────────────┘  alarm: batch jobs
                             D1: users, workspaces, members, tokens      R2 or S3: attachments
```

- **Worker** (`src/worker/index.ts`): sessions and personal access tokens, workspaces and roles in D1, the REST API, file uploads through `src/worker/attachments.ts`, public forms, the hosting extension point (see below), and the static web app.
- **Base Durable Object** (`src/worker/base-do.ts`, engine in `src/worker/base/store.ts`): owns all data of one base in its private SQLite database, applies every write, recomputes dependent fields, pushes changes to connected clients over WebSocket Hibernation, and runs long jobs from its alarm.
- **Web app** (`src/web`): React with Glide Data Grid (canvas, virtual scrolling) for the grid.

## Storage layout inside a base

| Rule | Why |
| --- | --- |
| One physical SQLite table per user table (`t_1`, `t_2`, ...) | A shared table with a `tbl` column made the query planner pick unrelated indexes and slowed filters 2 to 4 times in load tests. |
| Each row is a JSON document keyed by field id | Adding, renaming or deleting a field only changes metadata: no `ALTER TABLE`, no locking, no 100-column limit. Deleted fields leave keys behind that are ignored on read. |
| No expression indexes on the row JSON | They are rewritten on every write; in tests they tripled rows written and made full-column recomputes 3 times slower. |
| Manual order is a fractional index string with its own index | Dragging a row writes one row; the first page of a view is an index walk. |
| Links live in a pair table per link field (`l_1(a, b)`, indexed both ways) and are mirrored into both cells as `[{ id, t }]` | Reverse lookups ("which tasks point at this project?") use the index instead of scanning JSON. The cached title `t` is what the grid shows. |
| Lookups, rollups and formulas are materialized into the row | Reads are free; writes update only what depends on the change. |

## Keeping computed fields correct

A write goes through one transaction (`BaseStore.run`):

1. Coerce the incoming values to each field's stored form (`src/shared/cells.ts`). With `typecast`, unknown select options and linked records are created.
2. For link cells, diff old and new ids, update the pair table and patch the inverse cell on the other side.
3. Propagate: for every touched row, recompute local computed fields in dependency order (lookups and rollups depend on their link field, formulas on the fields they reference). Then follow incoming links: rows elsewhere whose lookups or rollups target a changed field, or whose link titles show a changed primary field, are queued and processed the same way. Cycles are rejected when a formula is saved.
4. Save each changed row with its revision and field versions. Append one ordered event for the affected tables in the same transaction. After commit, broadcast the rows or ask clients to reload when more than 500 rows changed.

`_jobs` stores column conversions, index builds and recomputations. Tables with up to 2,000 rows normally finish inside the request. Each alarm processes up to four maintenance batches of 500 rows. Each batch commits its cursor with the record changes. `_job_retry` records failures and retry deadlines after 1, 10 and 100 seconds. After three retries the queue pauses. A creator can retry the failed job in the base header. The header lists stale fields and their transitive dependents, including lookups and rollups across tables.

While maintenance is pending, the base delays automation execution and AI generation. `_trigger_wait` holds record conditions that reference stale fields. Once computation finishes, the alarm evaluates up to 100 deferred conditions against the current records per pass. It skips deleted records and changed or disabled automation definitions. Enqueuing a run and removing its deferred condition share a transaction. CSV export refuses to return partial data while maintenance, imports or bulk writes are pending.

## Bulk updates

The internal browser endpoint `POST /api/bases/:base/jobs/bulk` requires a session with write access. Send field IDs, stored cell values, a unique request ID and at least one complete filter. For example:

```json
{
  "requestId": "complete-tasks-2026-01",
  "tableId": "tblTasks",
  "filters": { "conjunction": "and", "conditions": [{ "fieldId": "fldDone", "op": "eq", "value": false }] },
  "cells": { "fldDone": true }
}
```

The response contains a job ID. Use `GET /api/bases/:base/jobs/bulk/:id` for progress or `POST /api/bases/:base/jobs/bulk/:id/cancel` to stop future batches. Cancellation does not undo committed changes. Reusing the same request ID with different input returns HTTP 409. The next submission removes completed jobs older than seven days.

`src/worker/base/jobs.ts` copies matching IDs and revisions into `_bulk_rows` in one SQLite statement. Each base accepts up to four pending bulk jobs. An alarm handles one batch of up to 100 records separately from maintenance. It checks the original session, current role and base visibility before writing. A schema version change stops the job. The `done` count includes deleted records in `skipped` and records with a changed revision in `conflicts`. Later matches never join the selection. Record writes, progress and removal of processed IDs commit together.

## Formulas

`src/shared/formula` is a dependency-free parser and evaluator for Airtable's formula language (81 functions), shared by the server and the browser (the field editor validates as you type). Formulas are stored with field ids (`{fldXXXX}`) and shown with names, so renaming a field never breaks a formula. HyperFormula was not used because of its GPL / commercial license.

## Browser state

`src/web/base/client.ts` exposes one `BaseClient` per open base. `clientState.ts` uses TanStack Query Core for base metadata only. `useBase` subscribes to metadata. Record views subscribe by table and view, and the toolbar subscribes to the view result. `baseSync.ts` handles WebSocket retries, sequence checks, presence and connection changes. A cursor update notifies the presence display and grid without notifying the base shell.

`RecordWindows` groups row payloads into at most ten windows of 200 rows across tables. The grid requests visible rows and up to 200 following rows. The cache evicts the least recently used window first and limits serialized row payloads to 16 MiB. One oversized row can remain alone. `client.diagnostics()` reports window count, row count, UTF-8 payload bytes and render counters. The byte count excludes ID lists, group keys, history, drafts and JavaScript object overhead.

Each view shares identical pending queries. A replacement query aborts the previous page, count, summaries and unscheduled reads. Pending edits overlay confirmed revisions. Disconnects keep the current text draft and its original revision in the editor. The client does not queue offline writes. Access loss clears local state before navigation.

## Record windows

`POST /api/bases/:base/query` accepts `limit` for hydrated rows and `idsLimit` for IDs. Both have a ceiling of 2,000. The default `limit` is 200. By default the ID limit matches the row limit, except that `limit: 0` requests up to 2,000 IDs without rows. The server reads one extra ID to detect another page. It returns group keys in ID order.

Use `nextCursor` as `cursor` with the same query for adjacent pages. Send a zero-based `offset` without a cursor for a jump. The base keeps up to 512 page boundaries subject to a budget of one million characters of query keys. SQLite seeks past the closest earlier boundary, or uses `OFFSET` on a cold jump. The ordering ends with `ord, id`. A cursor belongs to the caller's access context, query and base change sequence. Schema invalidation, eviction or a restart can also invalidate it. HTTP 409 requires a fresh query.

The default count is exact. `count: "defer"` omits `total` and sets `countPending` when another scan is necessary. Request `count: "only"` with the returned cursor for an exact total over the entire query. The gallery retains the loaded ID prefix. Calendar, timeline and board views render one page at a time because they inspect every displayed row.

`GridView.tsx` owns record navigation, query selection and collapse state. `GlideGrid.tsx` translates canvas events into record operations. The grid requests `grid: true` and uses the exact count as its extent once available. `GridWindows` resolves zero-based offsets against the returned base change sequence, `snapshot`. It caches ten ID pages of 200 records per view and prioritizes visible pages for retention. The view also retains the initial IDs for width sampling. The server rejects a changed sequence with HTTP 409. The client refreshes the query rather than retrying a write against different positions.

Grouped grids request ordered leaf counts on the initial query. SQLite groups by the same keys used for display. The server rejects outlines above 10,000 leaves or one million serialized key characters. `gridGroups.ts` indexes header and record spans. A collapsed span still contributes to query offsets. Record numbers include collapsed records but exclude headers. Go to row focuses a collapsed record's header. Open record opens the editor regardless of collapse state.

Range operations resolve IDs before writing and skip headers. Interactive ranges have limits of 2,000 rows and 100,000 cells. The record editor and range edits use the existing revision and undo checks. Select all matching includes collapsed records. It can clear one field through a bulk job with the selected filters, search, snapshot, expected count and up to 2,000 excluded IDs. A changed sequence or count stops submission. Bulk jobs do not enter the undo history.

Public v1 keeps decimal string offsets and a maximum page size of 100. The base evaluates `filterByFormula` before counting matches toward the offset. It stops after one additional match for REST. MCP requests an exact count and scans through the last match. Unindexed sorts, path filters and selective formulas can still cost a full scan. The page size bounds output, not CPU time.

## Aggregation

`BaseStore.aggregate` (`src/worker/base/aggregate.ts`) answers grouped counts, sums, averages, minimums and maximums for the MCP `aggregate` tool. It reuses the view query (filters as SQL) for the matching ids, then folds rows in 1,000-row batches inside the Durable Object, so only the groups leave it. Unlike the grid outline, this aggregate path does not use SQL `GROUP BY` over the row JSON. Multi-value cells (multiple select, links, users) count a record once per value; at most 1,000 groups are returned.

Date windows (`QueryInput.range`) compute each record's span in SQL (the date part of the start; the end field, or start plus duration, as the end; an end before the start counts as the start) and keep the records that overlap the window, so calendars and timelines load only what is visible. Grid grouping orders rows by the group fields first and returns each row's group keys; group summaries use `aggregate` with `fanOut: false`, whose keys are the same text, so the client joins them to header rows directly.

Dashboards add four options to the same engine. `range` keeps records whose date (a date-only value as is, a value with a time by its UTC day) falls in a day window, with the SQL of the view date windows. `sort: "key"` orders groups by their keys (numbers by value, text and dates naturally, empty last) instead of by the first metric. `limit` keeps the first groups and, with `other`, folds the rest into one `"__other__"` group: counts and sums add, averages are recomputed from sum and count, minimums and maximums combine, and unique counts are left empty because they cannot be added up. Drill-down (`POST /api/bases/:base/aggregate/records`) walks the same ids and calls `Aggregator.keysOf`, the function that assigns a row to its groups, so the records listed are exactly the ones counted; it returns at most 500 ids.

Each base keeps the last 200 aggregate results in memory, keyed by table and the request with its keys sorted. Any row write (everything goes through `run()`), schema change or member change clears the whole cache, not just the written table: lookups, rollups and link titles make one table's numbers depend on others, and a base-wide reset is the rule that is always right. The cache lives in the Durable Object's memory only, so eviction just empties it.

## Path lookups

A path lookup field collects the records of a target table that a record reaches through any chain of links, to any depth: "every platform account that depends on this email, through a GitHub sign-up, a Google sign-in or directly". Filtering it by "is empty" answers "which emails are not used on that platform yet". Code: `src/shared/paths.ts` (table level) and `src/worker/base/reach.ts` (record level).

- Direction: every link pair says which side depends on the other. By default the table the link was created in depends on the linked table (`linkSide` "a"), so bases from before path lookups need no migration; editors can flip a pair or mark it "Not a dependency" (`pathRole: "none"`), always on both fields at once. Walking links both ways would also step from the target back into unrelated branches: in a synthetic account graph that counted 31 to 33% more emails as used.
- Which links are walked: from the schema alone, every link pair that lies on some directed path from the source table to the target table, minus the pairs the field excludes. The field stores exclusions, not a list of links, so a link added later that connects the two tables is walked without editing the field.
- Not materialized: values are computed when rows are read (`getRows`, so the grid, REST, MCP, exports and automations) and never written into the row JSON, so writes cost nothing extra. Each page of rows is one breadth-first walk per row, layer by layer, with one query per pair table and layer against the pair tables' indexes; link lookups are shared between the rows of a page. A cell holds at most 100 records, sorted by id; `row.paths` carries the full count. A record appears among its own results only when a loop of links leads back to it.
- Filters: "is empty" and "is not empty" are the only conditions. One walk backwards from the matching target records finds every source record with a result, and the condition becomes `id [NOT] IN (...)`. The id set is cached per field and cleared at the same points as aggregate results (any write, schema or member change). Sorting, grouping, summaries, formulas, lookups and AI prompts cannot use path lookups.
- Limits: the walks of one read (a page of rows, or one filter) visit at most 200,000 records together and follow at most 64 links in a row, and a read spends at most 250 ms walking (the in-object clock stands still during SQL in production, so the record limit is the guard that holds there). A cell cut short shows "Incomplete". A filter that hits a limit fails with 422 instead of returning part of the set: a partial set would show used records as unused.
- Freshness: rows a person's write returns are filled after the commit; rows changed by jobs and imports are not. After each write the Durable Object tells open clients to refresh tables whose path lookups pass through a table the write changed (an edit to the field's own table alone does not count, since its link edits also change the linked table); clients fetch the rows they hold again instead of dropping them, so an open record stays on screen. Automation trigger conditions cannot use path lookups, since triggers compare a record before and after a write.
- Explaining a result: the same walk with parent pointers, stopped at the target, gives one shortest chain of records (`GET /api/v1/{base}/{table}/{record}/paths`).
- Value matches: a text, email, URL or phone field can be set to match a field of another table (`options.match`), so a table that names emails as text joins the walk without a link. A match is one more edge, with the same direction rules as a link (the matching table depends on the matched one unless flipped, or `pathRole: "none"`), listed and excluded like one. Since the row JSON gets no expression indexes, each field on either side of a working match has a key table `k_<field id>(v, id)` with indexes on `(v, id)` and `(id)`, holding the trimmed, lowercased value; a step over a match is one join of two key tables. `flush` rewrites a row's key only when that field changed, so other writes cost nothing; a new match fills its key tables in a job (`_keys.ready` marks them done), and until then cells over it are "Incomplete" and filters fail with 422 rather than miss records. A match that stops working (its column deleted or no longer text) keeps its setting but drops its key tables, and comes back when the column is text again. Matching rows carry `row.matches` (at most 100 records per field), which the grid uses to open the matched record. Open views of the matching table reload when the matched column, the matched table's primary field or its rows change; other edits there do not, since `MutationResult.fields` says which fields a write changed.
- Broken fields: when the target table is deleted, no link leads to it any more, or a target condition names a field that was deleted or changed, cells are empty and filters on the field fail with the reason. A condition on a path lookup other than "is empty" or "is not empty" fails the query (422) instead of being dropped, and formulas, `filterByFormula` included, cannot name path lookups, since cells hold at most 100 records. REST and MCP records carry `paths` with the full count for cells cut short.

Measured on `wrangler dev` on a laptop (2026-10-24, `/api/_bench` `paths_seed` and `path_*` ops) with 50,000 emails, 20,000 GitHub and 15,000 Google accounts registered with an email, 150,000 platform accounts on 20 platforms signed in through one of them, and recovery emails on 30% of emails (about 200,000 links): "is empty" filter for one platform with the cache empty 138 ms, a 100-row page of path lookup cells 22 ms, a new account then the same filter 176 ms. The answer, 8,882 emails used on the platform, is in line with the 8,862 a recursive SQL query found on an independently generated graph of the same shape. With `paths_seed?match=1` the 20,000 GitHub accounts name their email as text in a matching field instead of a link (same random draws): the same 8,882, the filter 115 ms against 100 ms for links in the same run, a page 19 ms against 15 ms, and 1,000 new GitHub rows with an email took 45 ms against 42 ms for the same rows in a plain text column.

## Real-time collaboration

`src/worker/base/history.ts` tracks `_meta.storageVersion` separately from the user schema version. Step 1 creates `_changes` and `_deleted`. Step 2 checks each record table for missing columns and adds them in a transaction per table. Startup can repeat an interrupted step. Existing rows start at revision zero with no field changes.

Each write uses the event sequence as the revision of every row it changes. Each row records its creation revision and the last revision of each changed field, even after a clear. Browser writes with a client ID must supply revisions. A stale edit can merge only if no requested field changed since that revision. Moves and deletes require the exact revision. A conflict aborts the batch and returns HTTP 409 with `record_conflict`, record ID, current revision and conflicting field IDs. Undo and redo use the revision returned by the previous operation, not the latest cache value. Legacy callers without a client ID can still submit unconditional writes. Those writes advance the same revisions.

Each browser opens a WebSocket to the base's Durable Object. The server checks current access on every upgrade. Live row messages precede the sequence checkpoint. A sequence gap triggers a reconnect. The server reads the last 1,024 events in order and combines missed table IDs into one refresh request. It never replays historical values. Missing history or a schema change resets the cache. An account or role change forces the browser to reopen the base. The event log does not replace the audit log.

For 30 days after record deletion, `_deleted` holds the original data, order, creation metadata and attachment keys. Restore consumes the matching deleted revision in the write transaction and assigns a new creation revision. An edit against the old record cannot modify its replacement. Storage scans remove expired snapshots.

## Automations

Automation definitions and runs live in the base's SQLite (`_automations`, `_auto_runs`), next to its tables. Definitions are not part of the schema that is broadcast to every open browser; editors fetch them separately, and the schema carries only the name and table of button automations.

- Detection: `BaseStore.run()` reports the rows a write touched directly, and record triggers are checked inside the same transaction, so a run is queued exactly when the write commits. Rows changed only as a side effect (a linked record's inverse link, a recomputed rollup) do not fire triggers. Imports, templates and background jobs do not fire them either.
- Execution: the Durable Object has one alarm, set to the earliest of pending background jobs, queued runs, retries, schedules and date triggers. Each alarm runs jobs, queues due schedules and date triggers, then executes runs for about 2 s; the rest wait for the next alarm, so edits are never blocked for long.
- Retries: record writes and step checkpoints commit together. Before sending email or a non-GET HTTP request, the executor persists a delivery ID and an uncertain outcome. Timeouts, interrupted delivery and ambiguous server errors leave the run failed. The run history asks the user to verify delivery and blocks replay. GET requests and confirmed rate limits can retry after 10 seconds, 1 minute and 5 minutes.
- Plan limits: runs over the month's limit of the workspace's plan are recorded as skipped with that reason; editors can always switch automations off or delete them.
- Loops: writes made by a run carry the chain of automations that led to them. An automation never fires from a chain that already contains it, and chains stop at 5.
- Outbound safety: HTTP steps refuse localhost and private network addresses (unless `AUTOMATION_ALLOW_PRIVATE` is set), including host names that resolve to them in the Docker image (its server resolves every outgoing request; Cloudflare cannot reach private networks at all), do not follow redirects, time out after 10 s and read at most 1 MB. Header values that look like secrets are masked in the run log. Mail credentials are encrypted with `SECRET_KEY`.
- Writing a run does not prune history row by row: a write that queues many runs prunes once per automation, keeping 1,000 finished runs and 30 days.

## AI fields

AI settings live in `options.ai` of ordinary fields, so filters, sorts, dashboards, exports and the APIs treat AI values like any other value of the field's type. Services and monthly call counts are in D1 (`workspace_ai`, `ai_usage`), keys encrypted with `SECRET_KEY` and decrypted only right before a call.

- Queueing: the same `onWrite` hook that checks automation triggers runs inside each write's transaction and queues cells in `_ai_queue` when a record is created or a field named in a prompt changes, due 2 s later; another change in that time moves the due time instead of adding a call. A person typing into an AI cell marks it `edited` in `_ai_cells`, and it is not regenerated until someone chooses Regenerate. Imports, templates and background jobs queue nothing. Whole-column requests are one `INSERT ... SELECT`, so 100,000 rows queue in well under a second.
- Before saving a model answer, the worker checks the queue entry and the revisions of the prompt fields, image fields and destination. It validates the answer and commits the cell with its queue completion.
- Running: the alarm runs at most 6 model calls at once (the Workers limit on simultaneous outgoing connections) for about 25 s, then sets itself again. Each entry has a sequence number that changes whenever it is queued again; an answer is written only if its entry still has the number it started with and the record still exists, so edits, stops and deletes made during a call win. Inputs are hashed, and an unchanged input does not call the model again.
- Errors: 429, 5xx, timeouts and connection errors retry after 10 s, 1 min and 5 min (or `Retry-After`); 401 and 403 mark the service's key as rejected and make its other cells wait 10 minutes, until an owner saves a new key; other errors and answers that do not fit the field (an option that does not exist, text where a number belongs) show on the cell with the model's raw answer.
- AI fields that read other AI fields wait for them, and cycles are refused when a field is saved. Cell states travel with the rows (`row.ai`), progress per field in an `aiProgress` message.

## Hosting extensions and plan limits

Billing is not part of this repository. A hosted edition is a separate Worker project that imports this app, calls `extendApp(hosting)` at module load and re-exports the app's handler and `BaseDO`; the app and every Durable Object run in the same bundle, so both see it. A `Hosting` (`src/worker/hosting.ts`) supplies:

- `plan(env, workspaceId)`: the workspace's plan name and limits (bases, records per base, attachment bytes, automation runs per month per workspace or per base, Workers AI calls per month), cached for 60 seconds by the Worker and by each Durable Object; `BaseDO.planChanged()` drops a base's cache at once. When `plan` fails, a base keeps its last plan and asks again 10 seconds later.
- `routes(app)`: extra routes (checkout, payment webhooks, an admin page), which run after the auth middleware; `exemptPaths` lists prefixes that skip the `x-rf` header check, for webhooks from payment providers.
- `billing(env, workspaceId, userId)`: the content of Settings, Billing (plan, usage bars, buttons that open a URL or POST and follow the returned URL, notes). Without it the tab is hidden.
- `onWorkspaceCreated`, `beforeWorkspaceDeleted` (throw an `HttpError` to refuse, for example while a subscription is live) and `scheduled` hooks.

Self-hosted instances use `DEFAULT_HOSTING`: plan "Self-hosted" with only `AUTOMATION_MONTHLY_RUNS` per base and `AI_WORKERS_MONTHLY_CALLS`.

Counting and enforcing stays here, with the numbers from the plan:

- Bases: counted in D1 when a base is created (also from a template or an Airtable import).
- Records: the base's Durable Object checks its total row count in `createRows`, so one record, a paste, a CSV or Airtable import, an automation step, a form, the REST API and MCP are limited the same way; a write over the limit fails as a whole. Linked records that typecast creates count too (a field conversion leaves names unlinked past the limit, since its batches cannot be refused halfway). The app asks `POST /api/bases/:base/rows/check` before a CSV import or a paste that adds records, so those are refused before anything is written. The empty rows of a new table are not limited, so a full base can still get a table.
- Attachments: `workspace_storage` in D1. An upload checks and adds its size, and the base records the file with the size the attachment store reported (`_files`), since sizes in cells come from clients. The hourly cron recounts every workspace: a file counts once while any cell refers to it, and for a day after upload even if it was never attached. Removed files free space at the next recount. The sweep waits for seven days without a reference in a live cell or a recoverable deleted record. Uploads made during a recount are kept.
- Automation runs: per base, the base's monthly counter; per workspace, `workspace_usage` in D1, written by each base's alarm about a second after runs are queued and read by a base with automations before each write, webhook and alarm. Runs that other bases queued in that last second are not seen yet, so a workspace can go slightly over. Runs over the limit are recorded as skipped.
- Workers AI: `ai_usage` in D1 against the plan's `workersAiCalls`.

Errors over a limit are `LimitError` (402 with `{ error, limit: { key, limit, upgradeUrl } }`); the app shows owners an Upgrade button (the plan's `upgradeUrl`, or the Billing tab) and tells other members to ask an owner. At 80% of any limit the home page shows a notice.

For local work, `DEV_TEST_HOSTING=true` in `.dev.vars` installs a test hosting with small limits and a fake Billing tab (`src/worker/dev-hosting.ts`); never set it in production.

## Account emails

Email verification and password reset use single-use tokens in `email_tokens` (stored as SHA-256 hashes; 24 hours for verification, 1 hour for reset; at most 5 emails per address per hour) and the instance's own mail: the `EMAIL` binding, or `MAIL_PROVIDER` with Resend or SMTP (the same Resend and SMTP code the automations use). A reset ends the account's other sessions.

## Performance

Measured through the load-test endpoints (`/api/_bench`) against the real engine: 50,000 rows, 15 fields (about 930 bytes per row as stored), 2,000 linked projects, a lookup, two rollups and a formula. Milliseconds per operation, timed in the Worker around the Durable Object call minus a no-op baseline.

| Action | Baseline from the 2026-10-12 prototype (production DO) | Rowflare engine, `wrangler dev` on a laptop (2026-10-13) |
| --- | --- | --- |
| Open a view: first page | 0.14 | 0.46 (first 300 ids + count; the full id list loads right after, 14) |
| Edit a cell + rollup update | 1.4 | 0.3 |
| Rename a record + lookup update | 2.3 | about 2 (23 linked rows rewritten) |
| Filter by any field | 74 | 58 |
| Sort by any field | 80 | 98 |
| Filter + sort | 155 | 85 |
| Kanban group counts | 125 | 81 |
| Group by a select field with count and sum (`aggregate`, used by MCP) | not measured | 328 (measured 2026-10-13 in a separate run where kanban group counts took 115) |
| Calendar month window: 6 weeks of a date field, 2,000 rows returned | not measured | 102 (2026-10-13; kanban group counts 81 in the same run) |
| Grid grouped by 2 fields with sum summaries (query plus two aggregates) | not measured | 743 (2026-10-13, same run) |
| Dashboard with 8 widgets (counts, sums, filters, month buckets, two-level groups, top 3 with Other, a year range), cache empty | not measured | 1,401 (2026-10-13; kanban group counts 65 in the same run) |
| The same dashboard, cached | not measured | 0.02 (2026-10-13, same run) |
| Full rollup recompute | 210 | 299 |
| Full formula column recompute | 575 | 306 |
| One 500-row recompute batch | not measured | 3 |
| Edit a cell + rollup update, with 3 record triggers on the table | not measured | 0.24 (2026-10-13; 0.20 without triggers in the same run) |
| Paste 1,000 rows and delete them | not measured | 24 (2026-10-13, same run) |
| The same paste with 3 record triggers (1,000 runs recorded) | not measured | 57 (2026-10-13, same run) |
| Execute 100 queued runs that read and update their record | not measured | 31 (2026-10-13, same run; kanban group counts 58) |

Local `wrangler dev` numbers are indicative only: clocks behave differently from production Durable Objects, where the in-object clock does not advance during synchronous SQL. Compare with the baseline column by running the same operations on a deployed Worker with the `BENCH_TOKEN` secret set.

Still to measure on production: cold start after eviction, queueing when many users edit one base at once, scroll frame rate of a 100,000-row grid, repeat runs across days and colos, and edit latency while a column recompute is running.

## Limits

- Designed for up to 50,000 rows per base (Airtable Team) with 125,000 rows supported (Airtable Business); ad hoc filters on 125,000 rows take roughly 0.4 to 0.8 s.
- A Durable Object holds up to 10 GB; attachments are stored in R2 or [external S3 storage](self-hosting.md#external-attachment-storage), not in the base.
- The Workers Free plan runs Rowflare for $0, but its 10 ms CPU per request and 5 million SQLite rows read per day are exhausted by about 100 filters a day on a 50,000-row base, so the Workers Paid plan is recommended for a team.
