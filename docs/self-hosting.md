---
title: Self-hosting on Cloudflare
description: Deploy Rowflare to your own Cloudflare account with one click or from the command line, or run it with Docker on any server. Requirements, created resources, settings, updates, backups and costs.
order: 10
---

Rowflare runs entirely inside your own Cloudflare account. Each base is one SQLite-backed Durable Object; a Worker serves the app and the REST API; D1 stores accounts and workspaces; R2 stores attachments.

If you would rather run it on your own server, use the [Docker image](#docker) instead. It needs no Cloudflare account.

## Cloudflare plan: Free to start, Workers Paid ($5/month) for a team

Rowflare deploys on the Cloudflare Workers Free plan for $0, which is enough to try it and for small bases. For a team we recommend the Workers Paid plan, which costs $5/month per Cloudflare account and covers the whole team, with unlimited users.

Limits of the Free plan:

- It allows 10 ms of CPU per request. A filter or sort on a 50,000-row base takes 74-80 ms inside the Durable Object.
- It allows 5 million SQLite rows read and 100,000 rows written per day. One filter on a 50,000-row base reads 50,000 rows, so roughly 100 filters a day use up the quota. Above a daily limit, requests fail until 00:00 UTC; nothing is billed.

The Paid plan includes 25 billion rows read per month.

## One-click deploy

1. Open the deploy link: <https://deploy.workers.cloudflare.com/?url=https://github.com/rowflare-oss/rowflare>
2. Sign in to Cloudflare. Cloudflare copies the repository into your GitHub or GitLab account and builds it.
3. Confirm the proposed resource names (the defaults are fine).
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
| `SECRET_KEY` | any long random string | Encrypts the AI service keys, Resend API keys and SMTP passwords that workspace owners save. Without it those credentials cannot be stored. Changing it makes saved credentials unreadable, so owners must enter them again. |
| `EMAIL_FROM` | `automations@your-domain` | Sender address for system email, used with the `EMAIL` binding below. |
| `MAIL_PROVIDER` | unset, `"resend"` or `"smtp"` | How account emails (email verification, password reset links) are sent when there is no `EMAIL` binding. See "Account emails" below. |
| `AUTH_EMAIL` | unset or `"code"` | `"code"` replaces passwords with a 6-digit code mailed to the person; needs account email. See "Sign in with an email code" below. |
| `MAIL_FROM` | `noreply@your-domain` | Sender address for account emails sent through `MAIL_PROVIDER`. |
| `RESEND_API_KEY` | secret | Resend API key, with `MAIL_PROVIDER=resend`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD` | `SMTP_SECURITY`: `starttls` (default), `tls` or `none`; the port defaults to 587 (465 with `tls`) | SMTP server for account emails, with `MAIL_PROVIDER=smtp`. Store the password as a secret. |
| `AUTOMATION_MONTHLY_RUNS` | `10000` (default) | Automation runs per base per month. `0` means no limit. Runs over the limit are recorded as skipped. |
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

### Sign in with an email code instead of passwords (optional)

After claiming a fresh instance, you can set `AUTH_EMAIL=code` with one of the account email setups above. People sign in by typing their email and the 6-digit code Rowflare mails to it. Sign-up and log-in share a page, but the first correct code only creates an account if public registration is open or the person is accepting a valid invite. Codes work once, for 10 minutes, with at most 5 wrong tries; an address gets at most 5 codes an hour, one network address at most 10, and the instance at most 1,000; the page answers the same whether or not an account exists or a limit was reached. Password sign-up, log-in, "Forgot password?" and the password section of Settings are turned off. Without account email the setting has no effect and the instance keeps passwords. Accounts that already have a password sign in with a code from then on.

These settings are only for account emails; automations' email steps use the mail settings each workspace owner saves under Settings, Email sending.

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
docker run -d --name rowflare \
  -p 8787:8787 \
  -v rowflare-data:/data \
  -e INSTANCE_SETUP_CODE \
  -e APP_URL=https://rowflare.example.com \
  ghcr.io/rowflare-oss/rowflare:latest
```

The same image is on Docker Hub as `rowflare/rowflare`.

Or with Docker Compose, using the `docker-compose.yml` in the repository and the same exported secret:

```sh
docker compose up -d
```

Open `/setup` on the instance and enter the code from your deployment environment (`printenv INSTANCE_SETUP_CODE` in a private terminal if you used the example above). Remove the code from the environment and recreate the container after claiming, keeping `/data`. Use the loopback URL for local setup or put a reverse proxy with HTTPS in front of it (Caddy, nginx, Traefik) before sending the code or a password over a network. Forward WebSocket upgrades on `/api/bases/*/ws` for real-time collaboration.

Images are published for `linux/amd64` and `linux/arm64`. Tags: `latest` (main branch), `1.2.3` and `1.2` for releases, and `sha-<commit>`.

The settings below are passed as environment variables (`-e MODE=selfhost`). The container also reads:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | Port the server listens on inside the container. |
| `DATA_DIR` | `/data` | Where Durable Objects, D1 and R2 data are stored. |
| `LOG_LEVEL` | `info` | Set to `debug` for verbose runtime logs. |

To build the image yourself: `docker build -t rowflare .`, or `docker compose up -d --build`.

Automations and AI fields run in the container the same way as on Cloudflare. System email (Cloudflare Email Service) and Workers AI are not available there; Resend, SMTP and own-key AI services work (for account emails, pass `MAIL_PROVIDER` and its settings), so pass `-e SECRET_KEY=...` to let workspace owners save their credentials. To use an Ollama on the same machine or network, also pass `-e AUTOMATION_ALLOW_PRIVATE=true`.

The hourly maintenance job runs inside the container. Differences from Cloudflare: everything runs on one machine, so capacity is limited by that machine's CPU and disk, and there are no D1 Time Travel restores (see backups below).

## Updating

Pull the latest code and deploy again:

```sh
git pull
bun install --frozen-lockfile
bun run deploy
```

If you deployed with the button, sync your fork with the upstream repository and Workers Builds deploys the new commit.

With Docker, pull the new image and recreate the container; the data volume is kept:

```sh
docker compose pull
docker compose up -d
```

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

- D1 Time Travel restores the accounts database to any point in the last 30 days on the Paid plan (`bunx wrangler d1 time-travel`).
- Export each base as CSV (per table) or JSON (whole base) and keep the files outside Cloudflare.
- Attachments live in your R2 bucket; copy it with any S3-compatible tool for an off-site copy.
- With Docker, everything is in the `/data` volume. Stop the container and copy the volume, or snapshot the disk it lives on.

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
