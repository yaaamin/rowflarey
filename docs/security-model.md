# Security model

This is the target policy, not a description of existing enforcement. Workspace membership is the tenant boundary. An instance account can have zero memberships, join several workspaces or be suspended independently.

## Instance directory implementation

Open **Settings > Directory** with an instance administrator session. The account menu also links to the directory. The directory lists workspaces, durable memberships, accounts and the latest 100 access events. It does not list base contents. Regular accounts and bearer tokens cannot use directory routes.

`0008_identity.sql` separates session grants and suspension status from ordinary membership. Administrators provide their current password or a fresh email code and a reason for each action. Temporary grants last one hour or one day, end on session deletion and never extend to another session or API token. The administrator can end a grant early. A permanent grant creates or upgrades an ordinary membership and therefore also affects personal access tokens. Grant creation, early termination and suspension changes require an audit entry in the same D1 batch.

Only another administrator can suspend an account. Before suspending a sole owner, assign another permanent owner to each affected workspace. Suspension deletes sessions and personal tokens but preserves membership. Restoration requires a new sign-in and new tokens. Removing a final ordinary membership does not provision another workspace.

On membership changes the Worker requests an immediate disconnect for the affected account. Each open base also renews its socket permissions in batches after 45 seconds. The Durable Object checks the authorization deadline before sending data. The deadline is the earliest of session expiry, grant expiry and 60 seconds since the last check. A failed renewal closes the affected sockets. The browser discards the open base on close code `4403`. The 60 second fallback is a design bound, not a measured service guarantee. Account for extra D1 reads and alarms on open bases.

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

## Planned permission extensions

Add commenter with comments. Plan flat groups, custom roles, then table, field and record restrictions. Never infer authorization from display settings. Test derived fields, totals, search, exports, WebSockets, MCP, public links and attachment reads against the same policy.

## Identity and credentials

Keep invite-only registration by default. Support disabled, restricted and public registration policies. Keep server-managed D1 sessions with revocation, inactivity limits and reauthentication. Retain password and email-code flows. Evaluate maintained authentication libraries against both runtime profiles before replacing them. Prioritize OpenID Connect, passkeys, authenticator codes and recovery codes. Require strong authentication for privileged production accounts by default. Defer SAML and directory synchronization.

Scope expiring tokens by capability, workspace and base. Use workspace-owned service accounts without browser login. Run automations as explicitly granted identities. Record the triggering principal separately. Administrators can restrict public sharing, invitations, exports, attachments, tokens, MCP, AI providers and outbound requests. Keep private network access off by default.

Keep provider credentials encrypted with versioned keys. Never return saved secrets in API responses. Redact sensitive inputs in logs. Retain audit history separately from short-lived recovery events. Include authentication, administrative actions, access changes, data mutations, exports, sharing and automation execution. Apply retention policy and current permissions when displaying history.
