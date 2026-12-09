# Rowflare: first-run setup on your own Cloudflare account

## Goal

Make a fresh Rowflare deployment feel like a finished product. The operator deploys it to **their own Cloudflare account**, opens the deployed URL, and sets up their instance in the browser. After setup, they manage registration and other day-to-day product policies inside Rowflare, without redeploying.

There is no Rowflare-hosted service, shared customer control plane, billing integration, or subscription plan in scope. Each deployment owns its Worker, D1 database, Durable Objects, and R2 bucket. A deployment can have multiple workspaces without making it a hosted SaaS. Prioritize the Cloudflare one-click path; keep the shared Worker compatible with Docker and document its equivalent setup path separately.

## What exists and what to improve

| Today | Opportunity |
| --- | --- |
| `src/worker/accounts.ts` treats an empty `users` table as open signup and reads `MODE` and `ALLOW_SIGNUP` on every check. The first ordinary signup is not a separate setup operation. | Separate claiming the deployment from registering an account. Store setup completion and signup policy in the instance's D1 database. |
| `src/web/pages/Auth.tsx` and `src/web/router.tsx` already handle login, signup, invites, and email codes. | Add a dedicated `/setup` screen using the existing auth shell. Reuse normal login and invite flows after setup. |
| `src/web/pages/Settings.tsx` has personal and workspace settings, but no place for deployment-wide policies. | Add an **Instance** tab for instance admins only. Keep workspace invites in **Members** and keep account email separate from workspace automation email. |
| `src/web/pages/Home.tsx` has a workspace switcher, and `/api/config` exposes base templates. | Give the first admin a clear next step: start with a template, import from Airtable, or create a blank base. Send invited users straight to the workspace they joined. |

## Phase 1 — Claim the instance and manage signups in the app

### Operator experience

1. **Deploy to Cloudflare.** The one-click deploy creates the resources in the operator's account. On the deployed URL, Rowflare shows **Set up your instance**, not the regular signup form. If the operator hasn't configured setup proof yet, the page points them to the Worker’s Cloudflare settings and explains the one-time step.
2. **Create the administrator account.** Ask for name, email, password, first workspace name, and the one-time setup code. Setup does not require a mail provider. Sign the admin in and open their first workspace. That workspace's owner role is separate from the deployment-wide admin role.
3. **Choose who can join.** Start in **Invite only**. From **Settings → Instance → Access**, an admin can enable **Allow public sign-ups** without changing `wrangler.jsonc`, an environment variable, or redeploying. Explain that public signup lets anyone who reaches the instance create an account and their own workspace; it never grants access to existing workspaces. Turning public signup off keeps existing accounts, sessions, and valid invites working.
4. **Return later.** After setup, the instance shows ordinary sign-in, with a signup option only when policy allows. `/setup` cannot be used again. A person invited by a workspace owner can join that workspace even when public signup is off.

### Backend and frontend work

- **Persist instance state.** Add a D1 migration under `migrations/` and register it in `src/worker/schema.ts` for one-click deploys. Store durable setup completion, `signup_policy` (`invite_only` or `open`), and explicit instance-admin assignments. Never infer setup state from user count after initialization. Never infer instance admin from workspace ownership.
- **Protect the first claim.** Add `POST /api/setup` behind the existing sign-in CSRF guard in `src/worker/index.ts`. For Cloudflare, use a one-time Worker secret configured by the deployment operator unless the one-click flow can supply equivalent operator-only proof. The secret is a bootstrap credential, not a registration setting, and setup completion renders it unusable. Do not let the first anonymous visitor claim a public URL. Use an atomic D1 operation for the claim, initial policy, user, admin role, workspace, and membership; issue the session only after commit. Ensure a failed or concurrent claim cannot strand setup or create a second admin. For Docker, document equivalent operator-provided proof; don't leave an anonymous fallback.
- **Wire setup and settings into the existing app.** Add `setupRequired` and effective `signupOpen` to the public `/api/config` contract, without exposing secrets or admin details. Keep policy reads uncached or revalidate them. Route only the relevant unauthenticated app entry points to `/setup`; preserve share, form, invite, and webhook routing. Add a session-only instance settings API (e.g. `GET/PATCH /api/admin/instance/settings`), enforce instance-admin authorization on the server, and record the actor, timestamp, and old/new policy on save. Return the signed-in user's instance-admin capability in `/api/auth/me` for navigation only.
- **Enforce policy in one place.** In `src/worker/accounts.ts`, make password signup, email-code verification, and any configured external sign-in provider use the same guarded account-creation path. Make authorization and the account/workspace or membership write consistent at commit, so a stale signup page or an already issued code cannot bypass a closed policy. Keep existing-user sign-in and invite acceptance separate from public account creation.
- **Preserve existing deployments.** Mark populated databases initialized and import the old effective signup policy once (`MODE=cloud` or `ALLOW_SIGNUP=true` meant open; otherwise invite-only). Don't automatically grant instance admin to the oldest account or a workspace owner. Provide an operator-authenticated adoption flow that explicitly designates an existing account. After migration the database wins. `MODE` also affects the automation-mail quota in `src/worker/auto/mail.ts`; preserve that behavior for existing installs or migrate it separately before removing the variable. Update `README.md`, `docs/self-hosting.md`, Wrangler, Docker, Helm, and dev/test fixtures to remove legacy signup instructions.

**Release gate:** the operator can deploy to their Cloudflare account, claim the instance once, and change signup policy in-app. Upgrades preserve existing logins, workspace access, and invite behavior; a workspace owner without instance-admin rights cannot edit the policy; settings survive restart/redeploy. Document claiming, admin adoption, and recovery.

## Next opportunities, in order

| Priority | Opportunity | Why it fits |
| --- | --- | --- |
| Next | **Instance → Authentication:** configure account email, send a test message, set verification policy, and enable email-code sign-in. | Removes routine mail/auth environment configuration. Keep account mail separate from workspace automation mail. Encrypt saved provider credentials with the deployment key; test mail and provide a recovery path before switching auth methods. |
| Next | **Instance → General:** display name, support contact, and invite-only instructions. | Lets the operator explain who the instance is for and how to get access without customizing the deployment. |
| Next | **First-workspace checklist:** start a base, import data, or invite teammates. | Helps an operator go from a running deployment to a usable workspace. Reuse existing templates and Airtable import rather than adding more setup steps. |
| Later | **Workspace → Members:** see active invites, revoke them, and show expiry. | Improves invite-only onboarding without giving workspace owners instance-wide controls. |
| Later | **Instance → Administration:** add or transfer admins, protect the last admin, and show settings audit history. | Gives teams a way to hand off ownership and recover access without reopening setup. |
| Later | **Instance → Diagnostics:** show whether account mail is configured, whether required Cloudflare services are reachable, and how to back up or restore the instance. | Helps self-hosters operate their own deployment without introducing an external management service. |

Keep Cloudflare resource bindings, root encryption keys, and network security controls deployment-managed. If the operator enables public registration, prioritize email verification, rate limits, and controls on resource-intensive actions: usage is billed to **their** Cloudflare account.

## Suggested implementation order and checks

1. Add migration, setup claim and admin authorization, legacy adoption, and registration enforcement.
2. Add `/setup`, Instance Access settings, and Cloudflare deploy and upgrade docs. Keep Docker/Helm configuration compatible.
3. Add worker coverage for concurrent setup and rollback, populated-instance migration/adoption, session and role checks, policy persistence, and password/code/provider/invite paths. Manually smoke-test fresh and upgraded Cloudflare deploys, a Docker install, and existing public links.
