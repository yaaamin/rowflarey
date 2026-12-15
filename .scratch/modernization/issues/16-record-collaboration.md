# Record comments, activity and notifications

Status: Awaiting user validation
Phase: 11
Blocked by: 04, 05, 06, 12

Add a side panel to the record dialog with comments and record activity. Comments can mention people who can open the record. Mentions and replies create in-app notifications and, when instance mail is configured, email notifications. Apply current permissions and enterprise policies to every list, mention and delivery.

## Baseline findings

- `src/web/base/RecordModal.tsx` renders fields only. There is no comment model anywhere in `src`.
- `src/worker/base/history.ts` keeps each row's current cells, `revision` and per-field `versions` clocks. `_changes` stores only changed table IDs for WebSocket replay, capped at 1024 events. No old or new cell values are kept, so activity can only start from the release that adds it. There is no backfill.
- Records live in the base Durable Object SQLite (`src/worker/base-do.ts`, `src/worker/base/store.ts`). Membership, grants, restricted bases (`base_readers`) and enterprise policies (`enterprise_policies`, `enterprise_members`) live in D1.
- `instanceMailer(env)` in `src/worker/account-mail.ts` sends account mail through Cloudflare Email Service, Resend or SMTP, or returns null. Workspace mail (`workspace_mail`) is reserved for automation steps.

## Design

### Storage

Base Durable Object, new storage version 3 in `migrateHistory`:

- `_comments(id, table_id, row_id, parent_id, author, body, mentions, created_at, edited_at, deleted_at)` with an index on `(table_id, row_id, created_at)`. `body` is plain text with mention tokens `@[usr_xxx]`. `mentions` is a JSON list of user IDs resolved when the comment is saved.
- `_activity(seq, table_id, row_id, actor, source, at, kind, fields)` with an index on `(table_id, row_id, seq)`. `kind` is `create`, `update`, `delete`, `restore` or `comment`. `source` is `user`, `bulk`, `automation:<id>`, `ai`, `undo` or `import`. `fields` holds `{fieldId: {from, to}}` for changed fields. Link, attachment and long text values are summarised, not copied in full. The row is written in the same transaction as `RecordHistory.save`, `archive` and `restore`, and the `seq` is shared with `_changes`.
- Retention: delete activity older than 90 days during the existing alarm cleanup. Comments are kept until the record is permanently purged. They are archived with the record in `_deleted` and come back when the record is restored within 30 days.

D1, migration `0012_notifications.sql`:

- `notifications(id, user_id, workspace_id, base_id, table_id, row_id, comment_id, kind, actor_id, excerpt, created_at, read_at, emailed_at)` with an index on `(user_id, read_at, created_at)`.
- `notification_settings(user_id, email_mentions, email_replies, updated_at)`.

### Who can do what

- Read comments and activity: anyone who can open the record in the full client (`read` capability). Limited enterprise readers use the reader API, which gets neither. Hide activity values for fields the caller cannot see.
- Write comments: anyone with `read`, viewers included. Authors can edit and delete their own comments. Base admins can delete any comment. Deletion leaves a placeholder that keeps the thread structure.
- Mention candidates: workspace members and effective grants with access to the base. For restricted bases, only owners and `base_readers`. For bases with an enterprise policy, only full-access owners. Exclude suspended accounts, service accounts and pending invites. The server re-checks every mention when the comment is saved. A user who loses access stops receiving notifications and sees nothing new.

### API

- `GET /api/bases/:base/tables/:table/records/:id/comments?cursor=`, plus `POST`, `PATCH /:comment` and `DELETE /:comment`.
- `GET /api/bases/:base/tables/:table/records/:id/activity?cursor=`, which merges activity rows and comment events into one feed, newest first, paged.
- `GET /api/bases/:base/mentionable?q=`, for the mention picker. It returns name, email and avatar initials, limited to 20 results.
- `GET /api/notifications?cursor=&unread=1`, `POST /api/notifications/read` (IDs or all), and `GET` and `PUT /api/notifications/settings`.
- WebSocket: a base broadcast of `{ type: "comments", tableId, rowId }` and `{ type: "activity", tableId, rowId }`, so an open record panel refreshes.

### Delivery

1. The base Durable Object saves the comment and its activity row, then enqueues one notification job per recipient using the existing job machinery, which protects against duplicate delivery.
2. The job re-checks the recipient's access, inserts the D1 notification and, if instance mail is configured and the user has email enabled, sends one email. The email contains the actor, the record title, the base name, an excerpt and a deep link to `/b/:base/:table/:view?record=:id`. It does not include other field values.
3. Mail is rate-limited per recipient, reusing the `underMailLimit` pattern. Mail failures are logged and retried with the job. An in-app notification never waits on mail.
4. The web client polls the unread count every 60 seconds and when the window regains focus. Per-user push over WebSocket is out of scope.

### Web

- `RecordModal.tsx`: a two-column layout with fields on the left and a side panel with **Comments** and **Activity** tabs on the right. Below 768 px the panel stacks under the fields as tabs.
- Comments: a thread list, a composer with an `@` picker that uses the `Combobox` component, Ctrl/Cmd+Enter to send, edit and delete on own comments, and optimistic posting with rollback on error.
- Activity: entries grouped by actor and minute, field name with old and new values using the existing cell renderers, and "Activity starts on <release date>" at the end of the list.
- Notifications: a bell with an unread badge in the workspace header, a popover listing notifications, mark-all-read, clicking an item opens the record, and a settings link under account preferences.

### Out of scope for the first version

Rich text and attachments in comments, reactions, notifications for watched records, field-change notifications, digests, and REST v1 and MCP access to comments.

## Open decisions

Decided on 2026-12-15:

- **Who comments:** anyone with `read` access to the record, including viewers.
- **Activity retention:** 90 days, purged by the cleanup alarm. The window will be configurable later.
- **Notification triggers:** @mentions only. Replies, comments on owned records and watched records come later.
- **Mail source:** instance mail (`instanceMailer`). On when configured, and each user can opt out. Workspace mail stays for automations.
- **Bulk changes:** one activity entry per affected row, with old and new values. Entries are labelled with their source: `Bulk update`, `Automation: <name>`, `AI` or `Undo`. Imports log only `Created by import`, without values.
- **Email timing:** one email per mention, sent right away. The cap is 10 per recipient per hour. Mentions over the cap stay in-app only.
- **Mention picker:** lists only people with access to the base. There is no hint that other people exist.

Round 2, accepted as recommended:

- **Undo label:** the client sends an optional `reason: "undo"` on rowOps. It is used only as a label. Restores (a create with `restoreRevision`) are labelled `Restored`.
- **Actor names:** activity saves the actor's display name at write time. Labels: `Form submission` (empty actor), `AI` (`ai`), `Service account: <name>` (`svc_…`) and `Automation: <name>` (`auto:<id>`). Names stay readable after a member leaves.
- **Deleted schema:** entries for a deleted field show "Deleted field changed" without values. `deleteTable` deletes that table's `_comments` and `_activity` in the same transaction.
- **Comment format:** plain text with line breaks kept and clickable web links. Mentions are stored as `@[usr_id]` and shown with the person's current name. The limit is 10,000 characters. No markdown.
- **Edit and delete:** an edit notifies only people it newly mentions. Deleting a comment removes its unread notifications. Self-mentions never notify. There is no time limit on edits, and edited comments show "edited".
- **Email excerpt:** up to 200 characters. Bases with an enterprise policy or base access restrictions get no excerpt, only the actor, record, base and link.
- **Real-time:** the base Durable Object pushes `{ type: "notification" }` through `getWebSockets(userId)` when the recipient has that base open. Otherwise the 60-second and window-focus checks apply.
- **Placement:** the bell goes in the `BasePage` header next to presence and undo/redo, and in the `Home` header. A **Notifications** section under Settings → Account holds the email setting, which is stored on the server.
- **Member removal:** `notifications` has foreign keys to `members(workspace_id, user_id)`, `bases(id)` and `workspaces(id)` with `ON DELETE CASCADE`. Comments stay with the saved author name.
- **Recovery:** add `_comments` and `_activity` to `fixed` in `src/worker/recovery/base.ts` and raise the archive `storageVersion` to 3. Add `notification_settings`, but not `notifications`, to the D1 `columns` in `src/worker/recovery/control-plane.ts`.

Round 3, accepted as recommended. All decisions are now settled:

- **Threads:** replies are one level deep. A reply to a reply joins the same thread, and the reply box pre-fills an @mention of the person being answered.
- **Read state:** opening a record marks that record's notifications read. Clicking a notification opens the record.
- **Notification retention:** read notifications are deleted after 30 days and unread ones after 90 days, by the scheduled maintenance job.
- **Create entries:** activity shows only "Created by <name>", without the starting values.
- **Comment counts:** shown only on the Comments tab in the first version. Grid, card and list markers are a follow-up.

## Implementation steps

1. Storage version 3 and the activity write path in `history.ts` and `store.ts`, with tests for each mutation kind, undo, bulk jobs, restore and retention.
2. Comments in the base Durable Object, the routes, mention resolution and permission checks, with tests for restricted and enterprise bases.
3. The D1 migration, the notification job, the mail template and settings, with tests that mailer null, rate limits and revoked access all suppress delivery.
4. The record dialog side panel, the comments UI and the activity UI.
5. The notification bell, popover and settings.
6. Docs: `security-model.md` (comments, retention, mail contents), `api.md`, and a roadmap row for issue 16.

## Implementation evidence

Step 1 (activity storage and write path) is implemented. Nothing has been run yet.

- `src/worker/base/history.ts` adds storage version 3 (`STORAGE_VERSION`), which creates `_comments` and `_activity` with their indexes. Existing bases upgrade on their next start.
- `src/worker/base/activity.ts` contains the source labels, bounded value summaries, field-change filtering, paged listing, 90-day expiry and table cleanup.
- `src/worker/base/store.ts`:
  - `flush` writes one entry per record a write with an actor changed: create, restore, update with field changes, or delete. It uses the same change sequence. Maintenance writes have no actor and are not logged.
  - `withActivitySource` labels writes. `deleteTable` drops the table's comments and activity.
  - `storageScan` (hourly) expires old activity, and comments of records whose 30-day restore window has closed.
- `src/worker/base-do.ts` accepts an optional `reason: "undo"` on row ops. `src/worker/base/jobs.ts` labels bulk jobs. `src/web/base/client.ts` sends `reason: "undo"` for undone edits and undone creates.
- Recovery: `_comments` and `_activity` are added to `fixed`. The archive and command-line manifests now require storage version 3. `docs/recovery.md` and `docs/deployment-profiles.md` are updated. Archives from storage version 2 restore only with the release that captured them.
- Tests: `test/worker/activity.test.ts` is new. `test/worker/revisions.test.ts` now expects storage version 3.

Step 2 (comments, routes, mentions and permissions) is implemented. Nothing has been run yet.

- `src/worker/base/comments.ts` handles add, edit and delete:
  - One-level threads, a 10,000-character limit, and mention tokens written as `@[userId]`.
  - Authors can edit their comments. Authors and base admins (`members` capability) can delete them.
  - Deletion clears the text and mentions and leaves a placeholder.
  - Each change returns the newly mentioned user IDs (without the author) for step 3.
- `src/worker/base-do.ts` adds `comments`, `commentOp` and `activity`. A comment change broadcasts `{ type: "comments", tableId, rowId }`. The open activity tab refreshes from the existing row messages, so there is no separate activity message.
- `src/worker/routes-comments.ts` is mounted at `/api` and requires a browser session:
  - `GET /bases/:base/mentionable?q=`
  - `GET` and `POST /bases/:base/records/:table/:row/comments`
  - `PATCH` and `DELETE /bases/:base/comments/:id`
  - `GET /bases/:base/records/:table/:row/activity`
- `mentionable()` lists workspace members who are not suspended. Bases with an enterprise policy list owners only. Restricted bases list owners and base readers. Mentions are checked against this list on every save.
- Change from the plan: the Activity tab lists record changes only. Comments have their own tab, and the API does not merge them into activity.
- Tests: `test/worker/comments.test.ts`.

Step 3 (notifications, email and settings) is implemented. Nothing has been run yet.

- `migrations/0012_notifications.sql` adds:
  - `notifications`, unique per base, comment, recipient and kind. Its foreign keys cascade on membership, base and workspace deletion.
  - `notification_settings`. A missing row means mention emails are on.
  - `src/worker/schema.ts` applies the migration at runtime.
- `src/worker/notifications.ts`:
  - `deliverMentions` inserts the notifications, pings the recipients' open sockets on that base through `BaseDO.notifyUsers`, and sends emails in the background through `instanceMailer`.
  - `withdrawComment` deletes unread notifications when a comment is deleted. `expireNotifications` runs in the scheduled cleanup.
  - Emails go only to verified addresses with mention emails on, capped at 10 per hour. The subject and body contain the actor, record title, base name, an excerpt (none on restricted or policy bases) and a deep link `/base/:base/:table?record=:id`.
  - Routes, browser session only: `GET /api/notifications` (`?unread=1`, `?before=`), `GET /api/notifications/count`, `POST /api/notifications/read` (`ids`, `all`, or `baseId`/`tableId`/`rowId`), and `GET` and `PUT /api/notifications/settings`.
  - The inbox and count hide notifications for bases the person can no longer open.
- `src/worker/routes-comments.ts` delivers notifications after add and edit, and withdraws them after delete. `BaseDO.commentOp` adds the record title.
- Recovery: D1 archives move to schema 12 and include `notification_settings`. `notifications` is on the excluded list. The control-plane, page, command-line and documentation references are updated.
- Tests: `test/worker/notifications.test.ts`.

Departures from the plan, to review:

- Delivery runs in the comment request, not as a base Durable Object job. Mentions were already checked against current access when the comment was saved, and the unique key stops duplicates.
- A failed email is logged and not retried. The in-app notification is unaffected.
- Emails go only to verified addresses, so a mistyped or unconfirmed address never receives record details. On instances where people never confirmed their email, nobody gets mention emails until they do.

Step 4 (record dialog side panel) is implemented. Nothing has been run yet, including in a browser.

- `src/web/base/RecordModal.tsx`: the dialog is up to 1080 px wide, with fields on the left and a sticky side panel on the right. Below 768 px the panel stacks under the fields. Opening a record marks its notifications read when the unread count is above zero.
- `src/web/base/RecordPanel.tsx`:
  - **Comments** and **Activity** tabs. The Comments tab shows a count, and the comment draft survives switching tabs.
  - Threads one level deep, with Reply (pre-fills an @mention of the person answered), Edit (own comments), and Delete (own comments, or any comment for workspace admins and owners).
  - Comment text is rendered as plain text. Mention chips and `http(s)` links are the only markup, and links open with `noopener noreferrer nofollow`.
  - The composer has an `@` picker backed by `/mentionable`, with arrow keys, Enter or Tab to pick and Escape to close; Escape does not close the dialog. Ctrl or Cmd+Enter sends. A character countdown appears near the 10,000 limit.
  - Activity lists entries newest first with an actor label per source, and each field change as old → new. Deleted fields show "Deleted field changed". It refetches whenever the record's revision changes, and older entries load in pages.
- `src/web/base/mentions.ts`: the composer shows @Name and stores `@[id]`. Longer names match first, and only names picked from the list are converted.
- `src/web/base/client.ts`: comment, activity and mentionable calls, `onComments` for the `comments` socket message, and the `notification` message refreshes the unread count. `src/web/notifications.ts` holds the shared unread count, with a 60-second poll and refresh on window focus.
- `src/web/base/base.css`: panel, thread, picker and activity styles.
- Tests: `test/unit/mentions.test.ts`.

Simplified from the plan:

- Comments post after the server confirms them, not optimistically. The button shows "Sending..." in the meantime.
- Activity entries are not grouped by actor and minute. Each write is one entry.

Step 5 (bell, list and settings) is implemented. Nothing has been run yet, including in a browser.

- `src/web/NotificationBell.tsx`: a bell with an unread badge (99+ cap) and a list popover.
  - Each item shows the actor, the record title, the excerpt, and the base name with a relative time. Unread items are highlighted.
  - Clicking an item marks it read and opens `/base/:base/:table?record=:id`.
  - The popover has Mark all read, Show older, and a link to the notification settings.
- The bell is in the `BasePage` header after undo and redo, and in the `Home` header before the account menu.
- `src/web/pages/NotificationSettings.tsx` is a **Notifications** card under Settings → Account with the mention email setting. It is disabled when the instance has no mail, and notes when the email address is unconfirmed.
- `src/web/ui.tsx` adds a `bell` icon. `src/web/styles.css` styles the bell and list. `relativeTime` moved to `src/web/notifications.ts`.
- Tests: `test/unit/relative-time.test.ts`.

Step 6 (documentation) is complete:

- `docs/security-model.md` has a new section, [Record comments, activity and notifications](../../../docs/security-model.md#record-comments-activity-and-notifications).
- `docs/api.md` has a new section, Comments, activity and notifications.
- `docs/implementation-roadmap.md` has the issue 16 row, phase 11 and its validation list.
- `docs/recovery.md` and `docs/deployment-profiles.md` were updated in earlier steps.

## User checks

None have run.

1. Run `bun run typecheck`.
2. Run `bun run test test/worker/activity.test.ts test/worker/comments.test.ts test/worker/notifications.test.ts test/worker/revisions.test.ts test/worker/recovery.test.ts test/worker/recovery-base.test.ts test/worker/recovery-maintenance.test.ts test/worker/jobs.test.ts test/unit/mentions.test.ts test/unit/relative-time.test.ts test/unit/recovery-cli.test.ts`, then the full `bun run test` and `bun run build`.
3. Rehearse base storage version 3 and D1 migration 0012 on a copy, then capture and restore one base and the D1 archive.
4. With two accounts, check:
   - comments, replies, edits, deletes, the mention picker and live updates;
   - restricted bases, enterprise policy bases and suspended accounts;
   - activity after edits, undo, bulk updates, imports, automations, AI fields, forms and restores;
   - the bell, mark read and deep links across bases;
   - mention emails, the hourly cap and the opt-out, with instance mail configured.
5. Review the record dialog and notification list at 390, 768 and 1440 px in both themes.
