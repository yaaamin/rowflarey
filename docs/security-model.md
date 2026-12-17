# Security model

This is the target policy, not a description of existing enforcement. Workspace membership is the tenant boundary. An instance account can have zero memberships, join several workspaces or be suspended independently.

## Instance directory implementation

Open **Settings > Directory** with an instance administrator session. The account menu also links to the directory. The directory lists workspaces, durable memberships, accounts and the latest 100 access events. It does not list base contents. Regular accounts and bearer tokens cannot use directory routes.

`0008_identity.sql` separates session grants and suspension status from ordinary membership. Administrators provide their current password or a fresh email code and a reason for each action. Temporary grants last one hour or one day, end on session deletion and never extend to another session or API token. The administrator can end a grant early. A permanent grant creates or upgrades an ordinary membership and therefore also affects personal access tokens. Grant creation, early termination and suspension changes require an audit entry in the same D1 batch.

Only another administrator can suspend an account. Before suspending a sole owner, assign another permanent owner to each affected workspace. Suspension deletes sessions and personal tokens but preserves membership. Restoration requires a new sign-in and new tokens. Removing a final ordinary membership does not provision another workspace.

On membership changes the Worker requests an immediate disconnect for the affected account. Each open base also renews its socket permissions in batches after 45 seconds. The Durable Object checks the authorization deadline before sending data. The deadline is the earliest of session expiry, grant expiry and 60 seconds since the last check. A failed renewal closes the affected sockets. The browser discards the open base on close code `4403`. The 60 second fallback is a design bound, not a measured service guarantee. Account for extra D1 reads and alarms on open bases.

## Passkeys

`0016_passkeys.sql` stores WebAuthn discoverable credentials in `passkeys`: the credential ID, the public key, the signature counter and transports. Private keys never reach the server. Passkeys are offered only to password and email-code accounts on instances that do not enforce OpenID Connect through the deployment. Accounts that use only a sign-in provider rely on that provider for passkeys.

* Every ceremony uses a single-use challenge that expires after five minutes. Only its hash is stored, in `webauthn_challenges`. Registration and confirmation challenges are bound to the browser session that requested them. Sign-in challenges are anonymous, capped at 1,000 open at once.
* The server requires user verification, checks the origin and relying-party ID against `APP_URL` (or the request origin), and refuses a signature counter that does not increase. A passkey sign-in creates a normal session through the same insert that refuses suspended accounts and changed sign-in settings.
* Adding a passkey requires fresh proof: the current password, a fresh email code, or a passkey confirmation. API tokens cannot list or change passkeys.
* A passkey confirmation (`passkey_confirmations`) counts as fresh authentication for that session only, for five minutes. Administrative actions accept it in place of the password or code, with the credential value `passkey`. Under deployment OpenID Connect it never counts.
* `sessions.method` records how a session started. Only password and code sessions are asked to add a passkey.

## Administrative oversight

All instance administrators can list every workspace and its membership without first joining. The ordinary workspace switcher lists only joined workspaces. The administrator directory must not return records or attachments.

An instance administrator can assign themselves a workspace role without owner approval. Require fresh authentication, a reason, a chosen role and either an expiry or explicit permanent grant. Record actor, prior role, granted role, scope, time and expiry in the same D1 transaction as the grant. If the audit write fails, deny the grant. The application must not allow administrators to alter their own audit history. Expiry must not remove unrelated membership changes. Protect the last owner and last instance administrator.

Removing the last membership preserves sign-in and account settings. Do not automatically create a replacement workspace. Respect policy for workspace creation, invitations and optional personal workspace provisioning at registration. Keep initial instance setup separate. Suspension revokes sessions and denies API access.

## Access decisions

Resolve the principal and tenant, enforce instance and workspace restrictions, then apply capability grants and resource restrictions. Deny by default. A token cannot exceed its owner's current authority. Recheck permissions on queued operations, replay and file access. Invalidate live subscriptions when grants expire or membership changes. Define and measure the maximum revocation delay before release.

## Workspace roles and private bases

`src/shared/permissions.ts` defines capabilities. Migration `0009_capabilities.sql` converts existing editor memberships and pending editor invitations to creator once. Review these grants on upgrade. New editors have record access only. Existing viewers and owners keep their roles.

| Role | Actions in an accessible base |
| --- | --- |
| Viewer | Read records, schema, attachments and exports. |
| Editor | Viewer actions plus record writes and attachments. Typecasting cannot add new select options. |
| Creator | Editor actions plus creating bases, modifying schema and shared views, public sharing, imports and managing automations. |
| Admin | Creator actions plus inviting and managing ordinary workspace members. Admins cannot assign or manage privileged roles. |
| Owner | Admin actions plus management of privileged roles, workspace settings, base restrictions and deletion. |

A workspace admin is not an instance administrator. On the workspace home page, owners can choose **Base access** in a base menu. Restricted bases admit workspace owners and explicitly selected members. The allowlist never increases a member's capabilities. Removing a membership removes its allowlist entries. An instance administrator must still obtain a qualifying workspace role. Public views, forms and incoming webhooks pause while a base is restricted. Lifting the restriction restores existing links. Existing scheduled jobs continue to run. Saving access settings disconnects open clients for that base.

**Settings > Account** lists active sessions. Revoking a session ends its temporary grants. **Settings > API tokens** creates credentials for a workspace or one base within it. A token's data access cannot exceed the intersection of its access level and its owner's current permanent role. Tokens cannot administer membership, tokens, sessions or the instance. The three levels are `read`, `write` and `schema`. The schema level includes sharing and automations. New tokens expire after 1 to 365 days. The default is 90 days. Migration gives existing tokens a 90 day rotation period. Name-only API clients retain broad resource scope and the schema level for compatibility. Use explicit scopes for new integrations.

## Record comments, activity and notifications

Comments, activity and notifications follow base access. They work only in a browser session. API tokens, service accounts, REST v1, MCP, public views and forms cannot read or write them.

- **Comments.** Anyone who can open a record can read and add comments, viewers included. Only the author can edit a comment. The author or a workspace admin or owner can delete it. Deleting a comment removes its text and mentions from storage and leaves a placeholder in the thread. Comments are stored in the base's Durable Object with the record's table and ID. A deleted record keeps its comments while it can be restored. They are removed when its 30-day restore window closes or its table is deleted.
- **Mentions.** The mention picker and the server use the same rule. They allow workspace members who are not suspended and can open the base: owners and selected members of a restricted base, and only owners of a base with an enterprise data policy. Pending invites, service accounts and session-only grants are excluded. The server checks every mention when a comment is saved. A mention of anyone else stays in the text but is never recorded or notified.
- **Activity.** Each record write by a person, form, automation, AI field, bulk update, import or service account adds an activity entry. Updates store old and new values for stored fields only, never for computed fields. Link changes keep linked record titles. Attachment changes keep file names, never storage keys. Text is cut at 1,000 characters, and values over 4 KB are replaced by a marker. Imports record only that they created records. Maintenance jobs such as recomputes and field conversions add no entries. Entries are deleted after 90 days. The `undo` label comes from the client and is never used to grant access. Activity is visible to everyone who can open the record. Do not keep values in a field that some readers of the record should not see in its history.
- **Notifications.** Only newly mentioned people are notified, never the author. Notifications are stored in D1 with the actor's name, the record title and an excerpt of up to 200 characters. Restricted bases and bases with a data policy get no excerpt. The inbox and unread count hide notifications for bases the person can no longer open. Removing a member, a base or a workspace deletes the related notifications. Read notifications are deleted after 30 days and unread ones after 90. Deleting a comment removes its unread notifications.
- **Email.** Mention emails use the instance's account mailer (Cloudflare Email Service, Resend or SMTP), never workspace automation mail. They go only to confirmed addresses with mention emails turned on, at most 10 per person per hour. A failed email is not retried. An email contains the actor, record title, base name, the excerpt rules above and a link that requires sign-in. Email leaves the instance and cannot be recalled.
- **Recovery.** Base archives (storage version 3) include comments and activity. D1 archives (schema 12) include notification settings but not notifications.

## REST service accounts

Migration `0010_service_accounts.sql` adds workspace-owned service accounts. They have no user record, browser login or workspace membership. Only a permanent workspace owner with a current browser session can manage them. Temporary grants and personal tokens do not qualify. Send `x-rf: 1` on writes.

Use `/api/workspaces/:ws/service-accounts` as the collection path:

- `POST` creates an account. Example body: `{"name":"Orders sync","baseId":"BASE_ID","level":"read","days":30}`. The level defaults to `read`. Use `write` for record changes. The lifetime is 1 to 365 days and defaults to 90.
- `GET` returns unrevoked accounts, including expired accounts, and the latest 100 credential events. Events contain actor and account IDs, action, base, level, expiry and time. They omit names, request bodies, secrets and hashes.
- `POST /:id/rotate` accepts `{"days":30}` or `{}`. Rotation can renew an expired account. It cannot change the base or level. Creation and rotation return `id`, `token` and `expiresAt` once. Store the token in a secret manager. Rotation invalidates the previous token for new requests without a grace period.
- `DELETE /:id` revokes the account and clears its hash. Rotation cannot restore it. Revocation remains available while the base is restricted.

Send `Authorization: Bearer TOKEN` to `/api/v1/`. The account can access one unrestricted base, including all its tables and fields. Do not grant access if the integration needs a smaller read scope. The token cannot use browser routes, private file downloads or MCP. Restricting the base pauses access and rotation. Removing the restriction restores access for unexpired credentials. Removing the issuing owner does not revoke a workspace credential. Deleting the base removes its accounts. Credential events remain until workspace deletion. These events do not audit individual record operations.

## Enterprise data policies

Migration `0011_enterprise.sql` adds [optional OIDC with provider-managed MFA](self-hosting.md#openid-connect-with-mfa) and base policies. They can be used independently. OIDC login events store an actor ID and time, not provider claims. Without OIDC, local sign-in does not enforce MFA.

A permanent workspace owner can open **Data policy** from a base's workspace menu. Saving even an empty policy restricts the full base to owners, including effective owner grants. Assign each non-owner to at most one flat group per base. A group selects a custom read-only role. Choose tables, plain fields and explicit record IDs, or opt in to all current and future records. An empty record selection grants no rows. **Base access** can narrow group access further.

Limited readers use a browser session and `GET /api/bases/:base/reader`. Each page contains up to 50 rows, ordered by record ID, with approved table and field names, IDs and scalar values. Record IDs can reveal gaps. Reader grants do not include AI, formulas, links, files, derived fields, search, totals, exports, WebSocket replay, REST or MCP. Do not copy sensitive output into a readable plain field. Schema version changes pause the reader until an owner reviews and saves the policy. Open readers refresh every 45 seconds; revocation cannot retract downloaded data.

`GET /api/bases/:base/policy` returns the policy, revision, approved schema version and latest 100 policy events. `PUT` requires the previous revision (`null` on creation), the reviewed schema `version` and `policy`. Removing a policy requires its revision and `policy: null`. Each change records actor, action, base, event ID and time in the same transaction. Policy history excludes cell values and group contents. Removal restores ordinary permissions and can reactivate shares, webhooks, service accounts, AI and automations.

While a policy is active, public links, incoming webhooks, service accounts and AI fields pause. Approving an automation grants its exact version full base access, including configured outbound actions. The run identifies `auto:<id>` separately from `trigger.by`. Queued runs and unfinished steps recheck approval. Editing the automation requires renewed approval. Approval cannot recall an in-flight request. Review automation outputs before exposing destination fields. Bulk jobs and Airtable imports recheck caller authority between batches; restart imports queued before this migration.

## Identity and credentials

Keep invite-only registration by default. Support disabled, restricted and public registration policies. Keep server-managed D1 sessions with revocation, inactivity limits and reauthentication. Retain password and email-code flows. Evaluate maintained authentication libraries against both runtime profiles before replacing them. Prioritize OpenID Connect, passkeys, authenticator codes and recovery codes. Require strong authentication for privileged production accounts by default. Defer SAML and directory synchronization.

Scope expiring tokens by capability, workspace and base. Use workspace-owned service accounts without browser login. Run automations as explicitly granted identities. Record the triggering principal separately. Administrators can restrict public sharing, invitations, exports, attachments, tokens, MCP, AI providers and outbound requests. Keep private network access off by default.

Keep provider credentials encrypted with versioned keys. Never return saved secrets in API responses. Redact sensitive inputs in logs. Retain audit history separately from short-lived recovery events. Include authentication, administrative actions, access changes, data mutations, exports, sharing and automation execution. Apply retention policy and current permissions when displaying history.
