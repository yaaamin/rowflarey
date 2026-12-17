---
title: Self-hosting on Cloudflare
description: Deploy Rowflare to your own Cloudflare account with one click or from the command line, or run it with Docker on any server. Requirements, created resources, settings, updates, backups and costs.
order: 10
---

This independent Rowflarey candidate retains the Rowflare application identifiers. Use a separate account or distinct resource names for staging. Do not connect a trial deployment to an existing instance. See [release qualification](release-qualification.md).

Rowflare runs entirely inside your own Cloudflare account. Each base is one SQLite-backed Durable Object; a Worker serves the app and the REST API; D1 stores accounts and workspaces; R2 stores attachments.

If you would rather run it on your own server, use the [Docker image](#docker) instead. It needs no Cloudflare account.

## Cloudflare plan selection

Check current Worker CPU, Durable Object storage and SQLite read and write quotas for the account. Measure the intended workload in staging before selecting a plan. The [historical measurements](architecture.md) do not establish a supported user count or record limit for this candidate.

## One-click deploy

1. Open the deploy link: <https://deploy.workers.cloudflare.com/?url=https://github.com/yaaamin/rowflarey>
2. Sign in to Cloudflare. Cloudflare copies the repository into your GitHub or GitLab account and builds it.
3. Confirm that the Worker, D1 database and R2 bucket names are unused.
4. Open the URL shown when the deploy finishes, for example `https://rowflare.your-subdomain.workers.dev`.
5. In your Worker’s **Settings → Variables and Secrets**, add a secret named `INSTANCE_SETUP_CODE`. Generate a private random value, for example with `openssl rand -hex 32`. From a configured checkout you can alternatively use `bunx wrangler secret put INSTANCE_SETUP_CODE`.
6. Reopen the deployed URL and enter the code in **Set up your instance**, along with your name, email, password and first workspace name. No email provider is required. Rowflare signs you in and opens that workspace. Remove the Worker secret after setup; the database already prevents a second claim.

### What the button creates

| Resource | Used for |
| --- | --- |
| Worker | Serves the web app and the REST API, routes each base to its Durable Object |
| Durable Object namespace | One SQLite-backed Durable Object per base: rows, fields, views, formulas |
| D1 database | Users, workspaces, memberships, invites, API tokens, instance settings |
| R2 bucket | Attachments, including files copied from Airtable |
| Cron trigger | Hourly maintenance jobs |

## Registration and instance access

New instances default to **Invite only**. A workspace owner can still invite people from **Settings → Members**. The account that claims the instance is both the first workspace’s owner and an instance admin; workspace ownership alone does not grant instance admin access.

Under **Settings → Instance → Access**, an instance admin can enable **Allow public sign-ups** without redeploying. Anyone who can reach the instance can then create an account and their own workspace, but cannot join an existing workspace without an invite. Turning the setting off preserves existing accounts, sessions and valid invites. Usage is billed to your Cloudflare account; consider restricting network access or adding rate limits before opening registration broadly.

## Settings (environment variables)

Set these in the Cloudflare dashboard (your Worker, Settings, Variables and Secrets) or in `wrangler.jsonc`. Store keys and passwords as secrets.

| Variable | Values | What it does |
| --- | --- | --- |
| `INSTANCE_SETUP_CODE` | secret | Private random code (32–512 characters) for the first setup. Remove after claiming. |
| `INSTANCE_ADOPTION_CODE` | secret | Separate private random code (32–512 characters) for [admin adoption and recovery](#adopt-or-recover-instance-admin-access). Leave unset otherwise. |
| `MODE` | `"selfhost"` (default) or `"cloud"` | Retains the legacy daily system email quota in `cloud` mode. It does not control registration after initialization. |
| `APP_URL` | `https://your-domain` | Public URL of the instance, used to build absolute links. |
| `SECRET_KEY` | any long random string | Encrypts saved sign-in settings and workspace credentials. Back up the key separately. Changing or losing the key after activation prevents Rowflare from loading saved sign-in settings. |
| `EMAIL_FROM` | `automations@your-domain` | Sender address for system email, used with the `EMAIL` binding below. |
| `MAIL_PROVIDER` | unset, `"resend"` or `"smtp"` | How account emails (email verification, password reset links) are sent when there is no `EMAIL` binding. See "Account emails" below. |
| `AUTH_EMAIL` | unset or `"code"` | `"code"` replaces passwords with a 6-digit code mailed to the person; needs account email. See "Sign in with an email code" below. |
| `MAIL_FROM` | `noreply@your-domain` | Sender address for account emails sent through `MAIL_PROVIDER`. |
| `RESEND_API_KEY` | secret | Resend API key, with `MAIL_PROVIDER=resend`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD` | `SMTP_SECURITY`: `starttls` (default), `tls` or `none`; the port defaults to 587 (465 with `tls`) | SMTP server for account emails, with `MAIL_PROVIDER=smtp`. Store the password as a secret. |
| `AUTOMATION_MONTHLY_RUNS` | `0` (default) | Automation runs per base per month. `0` (the default) means no limit. Runs over a limit you set are recorded as skipped. |
| `AUTOMATION_ALLOW_PRIVATE` | `"false"` (default) or `"true"` | Let automation HTTP steps and AI services reach localhost and private network addresses (and accept `http://` AI service addresses), for example a local Ollama. Only for servers on a private network that call internal services. In Docker, the server otherwise resolves every outgoing request and refuses host names that point at private addresses. |
| `AI_WORKERS_MONTHLY_CALLS` | unset (no limit) | Workers AI calls per workspace per month, when the `AI` binding below is set. Calls over the limit mark cells "This month's Workers AI quota is used up". Own-key services have no limit. |

### System email (optional)

Automations can send email through Cloudflare Email Service without any setup by workspace owners. Add a `send_email` binding named `EMAIL` to `wrangler.jsonc` and set `EMAIL_FROM`:

```jsonc
"send_email": [{ "name": "EMAIL" }]
```

The sender domain must be onboarded to Cloudflare Email Service, which is in Beta and needs the Workers Paid plan. In cloud mode each workspace can send 100 system emails a day. Without the binding, workspace owners can still set up Resend or SMTP under Settings, Email sending.

### Account emails (optional)

With a way to send email, Rowflare mails a link to confirm the address after sign-up (the app shows "Check your inbox to confirm your email" with "Send again" until it is confirmed; unconfirmed accounts work normally) and offers "Forgot password?" on the login page. Reset links work for one hour and sign out the account's other sessions; confirmation links work for 24 hours. An address gets at most 5 of these emails an hour, and "Forgot password?" answers the same whether or not an account exists.

Rowflare uses the first of these that is set up: the `EMAIL` binding with `EMAIL_FROM` (Cloudflare Email Service, as above), `MAIL_PROVIDER=resend` with `RESEND_API_KEY` and `MAIL_FROM`, or `MAIL_PROVIDER=smtp` with the `SMTP_*` settings and `MAIL_FROM`. Without any of them, the links are not offered and the "Forgot password?" page asks people to contact whoever runs the instance. Accounts that existed before this feature count as confirmed.

### Configure sign-in in the browser

After the initial claim, open **Settings > Instance > Authentication** as an instance administrator. Set a stable random `SECRET_KEY` once at deployment. For sign-in connectors, set `APP_URL` to the public HTTPS origin. For local development, open `http://localhost:5173` or `http://localhost:8787` directly. Provider changes do not require redeployment.

1. Enable password, email code, or both. You can add up to 12 connectors alongside either. Each needs a distinct issuer and button name. Users can choose any enabled method on login, signup and invite pages. Registration policy still applies. Only custom OpenID Connect requires MFA claims. Google and Microsoft sign-ins do not satisfy the deployment MFA policy.
2. Choose deployment mail, Resend, SMTP or Off. Email codes require working account mail. SMTP supports STARTTLS on port 587 or TLS on port 465. Disable mail only if users do not depend on email links. These settings also apply to password resets, account verification and mention emails. Workspace automation mail stays separate.
3. Under **Sign-in connectors**, add each provider. Keep the page open while registering the exact redirect URI shown for each connector. Enter the client ID and secret. Do not set deployment `OIDC_*` variables for optional sign-in. Keep outbound network restrictions in place because hostname checks cannot verify DNS destinations.
   * **Google:** Register a web application. Verified Gmail and Google Workspace addresses can sign in by email. For other addresses, sign in locally first and choose **Settings > Account > Connected accounts > Connect**.
   * **Microsoft:** Register a web app for a single Entra tenant. Enter its directory ID as a UUID. Use a distinct button name for each tenant. Users must connect Microsoft under **Settings > Account** after local sign-in. Rowflare uses the issuer and subject, never the Microsoft email claim, to identify the account.
   * **Custom OpenID Connect:** Enter an HTTPS issuer and optional MFA assurance value. Follow the provider requirements under [OpenID Connect with MFA](#openid-connect-with-mfa), but use the redirect URI shown in the editor.
4. Confirm your current sign-in method and choose **Test and review**. Paste the confirmation sent to your admin email if mail is enabled. Test each new or changed connector in its own tab. For custom OpenID Connect, use your administrator email. Tests do not sign you in or link accounts. Return to the first tab and choose **Activate settings** within five minutes. Removing a connector hides its button but keeps the issuer and subject links if you add the same provider again.

Activation invalidates outstanding sign-in codes and email links. Removing a method or changing the OpenID issuer, client ID or MFA assurance value also ends all browser sessions and revokes personal API tokens. Users with unverified passwords must verify their address or reset their password before using an alternative method. Users without passwords can use **Forgot password?** to set one if password sign-in and mail are enabled. To switch from codes alone to passwords alone, enable both first, confirm a working admin password, then disable codes.

Until activation, the deployment settings below apply. After activation, D1 controls local sign-in. Deployment mail applies only if selected. A deployment with any `OIDC_*` setting still enforces OpenID Connect exclusively and locks the editor.

**Operator recovery.** Keep a secure backup of `SECRET_KEY` and the active `instance_auth` row before changes. Restore the original key if it was lost. If a provider fails and no sign-in works, stop traffic and back up D1. Restore the known working `instance_auth` row with its matching key, or remove that row only after reviewing the deployment defaults and confirming a working admin credential. Clear `instance_auth_drafts`, `sessions`, `api_tokens`, `email_codes` and `email_tokens` before reopening access. Test sign-in privately first. Removing the row can re-enable legacy password access. Do not reuse the initial setup code.

### Sign in with an email code instead of passwords (optional)

After claiming a fresh instance, you can set `AUTH_EMAIL=code` with one of the account email setups above. People sign in by typing their email and the 6-digit code Rowflare mails to it. Sign-up and log-in share a page, but the first correct code only creates an account if public registration is open or the person is accepting a valid invite. Codes work once, for 10 minutes, with at most 5 wrong tries; an address gets at most 5 codes an hour, one network address at most 10, and the instance at most 1,000; the page answers the same whether or not an account exists or a limit was reached. Password sign-up, log-in, "Forgot password?" and the password section of Settings are turned off. Without account email the setting has no effect and the instance keeps passwords. Accounts that already have a password sign in with a code from then on.

These settings are only for account emails; automations' email steps use the mail settings each workspace owner saves under Settings, Email sending.

### Passkeys

Passkeys are on for every instance that does not enforce OpenID Connect through the deployment `OIDC_*` variables. There is nothing to configure. They are the recommended way to sign in:

* The login, sign-up-by-code and invite pages show **Sign in with a passkey** first. The email field also offers saved passkeys in the browser's autofill list. Password and email code stay available below it.
* After a password or email-code sign-in, people without a passkey are asked to create one. **Not now** hides the prompt for 14 days. **Settings > Account > Passkeys** always offers it and strongly recommends it while the account has none.
* Adding a passkey needs the current password or a fresh email code, or confirmation with an existing passkey. Removing one does not. Rowflare emails the account owner when a passkey is added or removed, if account mail is set up.
* Wherever Rowflare asks for the current password or code before a sensitive change (Instance settings, the Directory, connecting a provider), people with a passkey can choose **Confirm with a passkey instead**. The confirmation lasts five minutes for that browser session.
* Passwords are not removed. They stay as a backup next to the passkey, and password reset still works as before.

People who sign in only through a Google, Microsoft or custom OpenID Connect button are not asked to create a passkey. Their provider manages passkeys and MFA for them. Where the deployment enforces OpenID Connect, the passkey endpoints answer 404.

Passkeys are tied to the domain. Rowflare uses the hostname of `APP_URL`, or of the request when `APP_URL` is not set. If you later move the instance to another domain, existing passkeys stop working, and people sign in with their password or email code and add a new passkey. Browsers allow passkeys only on HTTPS origins and on `localhost`, so for local development open `http://localhost:5173`, not `http://127.0.0.1:5173`.

### AI services (optional)

Workspace owners add AI services under Settings, AI services: Anthropic, or any OpenAI-compatible service with its address and model (OpenAI, DeepSeek, Qwen, Kimi, Zhipu, OpenRouter, Gemini, Ollama). This needs `SECRET_KEY`. Calls are billed to the owner's own key.

To also offer Workers AI without a key, add the binding to `wrangler.jsonc`; calls are billed to the Cloudflare account that runs Rowflare, so consider `AI_WORKERS_MONTHLY_CALLS`:

```jsonc
"ai": { "binding": "AI" }
```

The binding is left out of the default configuration because `wrangler dev` and the tests would then need a Cloudflare login.

## Permission migration

Back up D1 before deploying migration `0009_capabilities.sql`. It maps existing editors and outstanding editor invitations to Creator to preserve schema access. Review those roles after upgrading. Existing API tokens enter a 90 day rotation window. Replace them with scoped tokens before expiry. See [workspace roles and private bases](security-model.md#workspace-roles-and-private-bases).

## Manual deploy

Run these commands at the root of this checkout with Bun 1.4.3 and Node.js 22 installed.

```sh
bun install --frozen-lockfile
bunx wrangler login
bun run deploy
```

`bun run deploy` builds the web app and deploys the Worker with its Durable Object, D1, R2 and cron bindings. Wrangler creates the D1 database and R2 bucket on the first deploy, and the Worker creates its D1 tables on the first request, so there is no separate migration step. Follow steps 5–6 in [one-click deploy](#one-click-deploy) to claim the instance.

## Docker

The Docker image runs the same Worker code as the Cloudflare deploy, in workerd (Cloudflare's open-source Workers runtime) through Miniflare. Durable Objects, D1 and R2 are stored as SQLite databases and files under `/data`, so mount a volume there.

```sh
export INSTANCE_SETUP_CODE="$(openssl rand -hex 32)"
docker build -t rowflarey:local .
docker run -d --name rowflare \
  -p 127.0.0.1:8787:8787 \
  -v rowflare-data:/data \
  -e INSTANCE_SETUP_CODE \
  rowflarey:local
```

The example builds the checked-out source. No upstream image is required.

Or with Docker Compose, using the `docker-compose.yml` in the repository and the same exported secret:

```sh
docker compose up -d
```

Open `/setup` on the instance and enter the code from your deployment environment (`printenv INSTANCE_SETUP_CODE` in a private terminal if you used the example above). Remove the code from the environment and recreate the container after claiming, keeping `/data`. Use the loopback URL for local setup or put a reverse proxy with HTTPS in front of it (Caddy, nginx, Traefik) before sending the code or a password over a network. Forward WebSocket upgrades on `/api/bases/*/ws` for real-time collaboration.

The candidate workflow targets `linux/amd64` and `linux/arm64`. It does not publish `latest`. Use a verified digest only after independent publication.

The settings below are passed as environment variables (`-e MODE=selfhost`). The container also reads:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | Port the server listens on inside the container. |
| `DATA_DIR` | `/data` | Where Durable Objects, D1 and R2 data are stored. |
| `LOG_LEVEL` | `info` | Set to `debug` for verbose runtime logs. |

To build the image yourself: `docker build -t rowflare .`, or `docker compose up -d --build`.

Automations and AI fields run in the container the same way as on Cloudflare. System email (Cloudflare Email Service) and Workers AI are not available there; Resend, SMTP and own-key AI services work (for account emails, pass `MAIL_PROVIDER` and its settings), so pass `-e SECRET_KEY=...` to let workspace owners save their credentials. To use an Ollama on the same machine or network, also pass `-e AUTOMATION_ALLOW_PRIVATE=true`.

The hourly maintenance job runs inside the container. Differences from Cloudflare: everything runs on one machine, so capacity is limited by that machine's CPU and disk, and there are no D1 Time Travel restores (see backups below).

## Operation logs

Set `OPERATION_LOGS=true` in the Worker or Docker environment to emit JSON events to the runtime console. Helm accepts this setting through `extraEnv`. Leave it unset for normal operation unless you have planned log volume and retention. Server errors still emit an HTTP event when operation logs are off.

| Event | Interpretation |
| --- | --- |
| `http` | The Worker records the registered route pattern, method, status, duration in milliseconds and a generated request ID. Group by status to count failures. The ID matches `X-Request-Id` on ordinary API responses. |
| `query` | Grid windows and REST or MCP record pages report elapsed RPC time, query kind, failure status and returned row count on success. Join to `http` by request ID. This is not a CPU or browser paint measurement. |
| `alarm` | Each completed or failed processing attempt reports the socket count and a queue snapshot for that base. Counts stop at 1001, which means at least 1001 entries. Paused jobs are a subset of computation jobs. `failed` describes the alarm handler, not individual job results. |
| `socket` | Open, close and error events report the number of open connections on that object. These are snapshots, not a cluster-wide active user count. |

The application events exclude raw URLs, client request IDs, headers, query expressions, record contents and exception messages. Runtime access logs, reverse proxies and external log services have independent settings. Review them before collecting traces. Maintenance requests and `/api/live` bypass the application middleware. Use the recovery CLI report for maintenance evidence.

## Updating

Pull the latest code and deploy again:

```sh
git pull
bun install --frozen-lockfile
bun run deploy
```

If you deployed with the button, sync your fork with the upstream repository and Workers Builds deploys the new commit.

With Docker, take a snapshot before changing versions. Rebuild the local image and recreate the container with the same volume:

```sh
docker compose up -d --build
```

### OpenID Connect with MFA

This section describes deployment enforcement. Leave every `OIDC_*` setting empty to keep local sign-in. **Setting any one switches the entire instance to OpenID Connect**, including administrators. A partial configuration can lock everyone out. Test on a copy first and keep deployment access for rollback.

1. Use a trusted issuer that verifies and controls the email addresses of existing accounts, especially administrators. First login links by verified email; subsequent logins require the same issuer, subject and email. New accounts follow registration and invite rules.
2. Register a confidential web client with the exact callback `https://your-host/api/auth/oidc/callback`. Require discovery, authorization code flow, PKCE S256, `client_secret_post`, and RS256 or ES256 ID tokens. Request scopes are `openid email`. The ID token must include a verified email, nonce, recent `auth_time` and `mfa` in `amr`. Alternatively set `OIDC_MFA_ACR` to a provider-defined `acr` value that guarantees MFA.
3. Set `APP_URL` to the public HTTPS origin, `OIDC_ISSUER` to the exact HTTPS issuer and `OIDC_CLIENT_ID` to the registered ID. Supply `OIDC_CLIENT_SECRET` as a Worker secret or through container secrets. Compose forwards these settings; Helm supports `extraEnvFrom`.
4. Sign in again after setup. Sessions last eight hours. Directory changes require authentication within five minutes. Reissue personal tokens from a new session; previous local sessions and personal tokens are ignored, not deleted. REST service accounts remain separate.

Before reverting to local sign-in, review local passwords and revoke obsolete sessions and tokens. Removing all OIDC settings can restore previously valid local credentials. MFA enrollment and recovery are handled by the provider.

### External attachment storage

Instance admins can open **Settings > Instance > Attachment storage** and select **Configure S3**. Set `SECRET_KEY` on the deployment first. Enter the five values below and confirm your identity. **Test and save S3** checks bucket listing, not upload or delete permissions. Rowflare encrypts the configuration in D1 and never sends saved keys back to the browser. Enter both keys again when editing. Choose **Default R2 storage** to remove the saved S3 configuration.

Any S3 environment variable with a value locks the editor and overrides the saved configuration. Set all five together. Removing them reactivates any saved configuration. Without either configuration, Rowflare uses native R2 on Cloudflare or local R2 under `/data` on Docker. Attachment operations never fall back to R2 on an error.

Logical recovery archives exclude storage settings so a restore cannot write to the source bucket. Configure the target store through deployment settings before restoring. Keep a separate copy of the credentials.

| Setting | Value |
| --- | --- |
| `S3_ENDPOINT` | HTTPS origin without a bucket path, for example `https://s3.us-east-1.amazonaws.com`. Local tests can use HTTP on loopback. |
| `S3_BUCKET` | A dedicated private bucket that already exists. |
| `S3_REGION` | The provider's signing region, for example `us-east-1`. |
| `S3_ACCESS_KEY_ID` | Access key ID for this bucket only. |
| `S3_SECRET_ACCESS_KEY` | Secret access key. |

Use Worker secrets for credentials, container environment secrets for Docker or a Kubernetes Secret through `extraEnvFrom` for Helm. Compose forwards all five settings. The Docker outbound policy blocks private network destinations by default. Use a publicly reachable HTTPS endpoint with a private bucket. Do not relax the automation network policy for storage.

The provider must support path style requests, Signature Version 4, ranged GET, HEAD, ListObjectsV2, multipart uploads and DeleteObjects. Grant `s3:ListBucket` on the bucket and `s3:GetObject`, `s3:PutObject`, `s3:AbortMultipartUpload` and `s3:DeleteObject` on its objects. Set a lifecycle rule for abandoned multipart uploads. The Worker streams downloads and sends large uploads in 5 MiB parts. Each part consumes a subrequest.

Changing settings does not move files. Stop writes and background jobs, back up both stores, copy all objects with their exact keys and content types, and compare counts, sizes and checksums before switching. Keep the old bucket until you verify private and shared downloads. Keep the SQLite volume even when attachments are external.

### Upgrading an existing accounts database

Back up your data and keep your existing environment settings for the first request to the upgraded Worker. A database with users is already set up: accounts, sessions and invites are unchanged. The Worker imports the old effective registration policy once (`MODE=cloud` or `ALLOW_SIGNUP=true` meant open; otherwise invite-only). After the upgrade, the database wins and you can remove `ALLOW_SIGNUP`. Keep `MODE=cloud` if you rely on its automation-mail quota. No existing user is automatically granted instance admin access.

### Adopt or recover instance admin access

1. Choose an existing Rowflare account you control or trust. Make sure the intended administrator can actually sign in to that account; a workspace role or access to an email address alone is not evidence that an unverified Rowflare account belongs to that person.
2. Generate a fresh random hex code (`openssl rand -hex 32`). Deploy it as the `INSTANCE_ADOPTION_CODE` secret using Cloudflare Worker settings, a Docker environment variable, or a Helm Kubernetes Secret. It must be different from the original setup code.
3. Over HTTPS (or local loopback), send the code and the existing account’s email as JSON to `POST /api/setup/adopt` with `x-rf: 1`. For example, with `jq` and `curl`, enter the code without echoing it or putting it in your shell history:

   ```bash
   read -rsp 'Adoption code: ' code; printf '\n'
   read -rp 'Existing account email: ' email
   printf '%s\n%s\n' "$email" "$code" | jq -Rn '{email: input, code: input}' | \
     curl --fail-with-body -sS -H 'x-rf: 1' -H 'Content-Type: application/json' \
       --data-binary @- https://rowflare.example.com/api/setup/adopt
   unset code email
   ```

4. After `{"ok":true}`, remove the secret and have the designated user reopen **Settings → Instance**. The operation grants that account instance-admin access without changing its password, email verification, sessions or workspace roles. The same code cannot grant access again. Use a new code for another recovery.

If you lost the first admin’s password, use account mail’s password reset if it was configured, or use adoption to designate another accessible existing account. If there is no accessible account or mail recovery, restore a known-good backup or seek help from the deployment operator. Do not delete users or the settings row to reopen setup. Protect backups and remove any bootstrap or adoption secrets before restoring from a backup, since an older database may not record their use.

## Backups

For the experimental cross-profile workflow, see [portable recovery and owner replacement](recovery.md). It requires an offline maintenance deployment and a separate promotion step. The Linux launcher now requires `flock` and refuses concurrent ownership of the same locked data directory. Keep independent infrastructure backups.

- D1 Time Travel restores the accounts database to any point in the last 30 days on the Paid plan (`bunx wrangler d1 time-travel`).
- Export each base as CSV (per table) or JSON (whole base) and keep the files outside Cloudflare.
- Copy native R2 or the external S3 bucket separately. Preserve the object keys and content types.
- With Docker, stop the container and copy `/data` or snapshot its disk. This includes local R2 but excludes external S3 attachments.

## Costs on Cloudflare

Included in the $5/month Workers Paid plan (prices checked 2026-10-12):

| Usage | Included per month | Above the included amount |
| --- | --- | --- |
| Durable Object requests | 1 million | $0.15 per million |
| Durable Object duration | 400,000 GB-s | $12.50 per million GB-s (WebSocket Hibernation idle time is not billed) |
| SQLite rows read | 25 billion | $0.001 per million |
| SQLite rows written | 50 million | $1.00 per million |
| SQLite storage | 5 GB-month | $0.20 per GB-month |

Sources: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

Worked example (estimate): 2,000 filters or sorts a day on a 50,000-row base read about 3 billion rows a month, inside the 25 billion included. 100 full formula recomputes a month write about 5 million rows, inside the 50 million included. That team pays $5/month. The included amounts are shared across your whole Cloudflare account; your bill is the source of truth.

## Performance

Median milliseconds inside the Durable Object, test data with 15 fields and about 678 bytes per row, measured 2026-10-12:

| Action | 50,000 rows | 125,000 rows |
| --- | --- | --- |
| Open view, first page | 0.14 | 0.36 |
| Edit a cell + rollup update | 1.4 | 9-12 |
| Rename a record + lookup update | 2.3 | 5.2 |
| Filter by any field | 74 | 405 |
| Sort by any field | 80 | 406 |
| Filter + sort | 155 | 811 |
| Kanban group counts | 125 | 730 |
| Full rollup recompute | 210 | 1,353 |
| Full formula column recompute | 575 | 2,709 |
