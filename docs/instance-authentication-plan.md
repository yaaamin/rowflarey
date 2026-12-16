# Configure sign-in in instance settings

Implementation update: [the self-hosting guide](self-hosting.md#configure-sign-in-in-the-browser) describes the current UI. The original proposal below assumed exclusive modes. The implementation supports passwords, email codes and up to 12 optional connectors together. Administrators can add Google, Microsoft Entra ID and custom OpenID Connect providers. Deployment-enforced OpenID Connect stays exclusive. Operators must back up the active revision for recovery.

## Decision

Keep Rowflare's authentication code for this change. Add **Instance settings > Authentication** for the whole deployment. An instance admin should be able to change providers without editing environment variables or redeploying. This document proposes the change. It does not describe a shipped screen.

Keep the deployment encryption key outside the database. For installations without `SECRET_KEY`, explain that an operator must provision it once before saving credentials. Keep the trusted public origin under operator control. Do not infer it from an arbitrary request host. This separates routine provider changes from deployment trust. See [credential encryption](../src/worker/secrets.ts), [OIDC callback construction](../src/worker/oidc.ts) and the [existing setup plan](cloudflare-instance-setup-plan.md).

## Why not Better Auth now?

Better Auth supports [Cloudflare Workers](https://better-auth.com/docs/guides/cloudflare.md) and [D1 through its database adapter](https://better-auth.com/docs/concepts/database.md). Runtime compatibility is not the main issue.

| Requirement | What Better Auth supplies | What Rowflare would still need |
| --- | --- | --- |
| Configure an identity provider in the browser | The [SSO plugin](https://better-auth.com/docs/plugins/sso/oidc.md) accepts provider registrations through an API. | Restrict registration to [instance admins](../src/worker/instance.ts), manage encrypted drafts and prove the admin can sign in before enforcing the provider. |
| Sign in with an email code | The [email OTP plugin](https://better-auth.com/docs/plugins/email-otp.md) calls an application mail sender and allows automatic signup by default. | Supply the [mail sender](../src/worker/account-mail.ts) and preserve [invite and registration checks](../src/worker/accounts.ts) at account creation. Disabling all new signups also blocks legitimate new users unless we implement provisioning. |
| Preserve account identity | Better Auth supports [account linking and disabling implicit linking](https://better-auth.com/docs/concepts/users-accounts.md). | Preserve Rowflare's [verified email, issuer, subject and MFA requirements](self-hosting.md#openid-connect-with-mfa). Do not assume social login proves MFA. |
| Preserve access | Better Auth has [user, session, account and verification models](https://better-auth.com/docs/concepts/database.md#core-schema). | Map existing user IDs and password hashes, decide how to retire sessions, and preserve [suspension and personal token checks](../src/worker/auth.ts). |

Reconsider Better Auth if the product needs simultaneous social providers, passkeys or organization-specific SSO. Before adoption, prototype one existing user and one invited user on both deployment profiles. Require one session authority, stable Rowflare user IDs, no duplicate accounts, and equivalent authorization. Compare that work with extending the existing login routes. Do not run two independent login systems in production.

## Proposed admin workflow

Extend [Settings.tsx](../src/web/pages/Settings.tsx). Keep registration policy separate from sign-in. Preserve the current choice of one built-in mode at a time, as implemented in [Auth.tsx](../src/web/pages/Auth.tsx) and [the Worker routes](../src/worker/index.ts).

1. Show the active method and configuration source. Offer **Password**, **Email code** and **OpenID Connect** as radio buttons. Editing creates a draft. Saving a draft never changes login.
2. For account mail, choose Resend, SMTP or an existing Cloudflare email binding. Show only applicable fields. Offer a test to the current admin's verified address. Require the returned code before enabling email sign-in. Keep workspace automation mail separate. See [account mail precedence](../src/worker/account-mail.ts) and [deployment requirements](self-hosting.md#account-emails).
3. For OpenID Connect, show the exact callback URL and request issuer, client ID, client secret and optional MFA assurance value. Run a separate test callback bound to the admin, browser session and draft revision. Verify the [current claim requirements](../src/worker/oidc.ts) and match the current admin's identity. Never create users, link identities or issue normal login sessions during a test. Require an issuer trusted to control existing users' email addresses.
4. For password mode, prove the admin has a working password before switching. Provide a verified enrollment path for accounts created without a password. Explain recovery options for other users before activation.
5. Require recent authentication with the current method and an unexpired proof for the exact draft. Explain who must sign in again and which personal tokens will stop working. Apply the change atomically. Reject stale edits. Never activate a partially filled provider.

## Implementation order

1. Add versioned active and draft records to D1. Follow [instance policy writes](../src/worker/instance.ts) for admin checks and atomic audit writes. Add session-only read, draft, test and activate routes under `/api/admin/instance/authentication`. Never return secrets. Accept explicit keep, replace or clear operations. Encrypt credentials with [encryptSecret](../src/worker/secrets.ts). Audit actor, time, revision and method changes without secrets, codes or tokens. Restrict outbound provider tests to approved destinations, validate redirects and rate limit tests.
2. Resolve one effective configuration per request before [authentication](../src/worker/auth.ts), including public config, session and token checks, login, reset, verification and OIDC routes. Resolve the same settings for [notification mail](../src/worker/notifications.ts). Do not mutate shared Worker bindings. Keep the public response limited to sign-in options and capability flags. Reject stale callbacks and codes after activation.
3. Until the first activation, preserve existing environment behavior. Show inherited values as read-only metadata. Require explicit confirmation to take over. Once managed in D1, ignore legacy provider variables, including mail provider precedence. If decryption fails, do not revert to passwords or legacy credentials. Keep the last working revision and document an operator-only rollback that does not depend on the failed provider or reuse the setup code.
4. Ship mail and email-code configuration first. Then add OIDC after the test callback and recovery procedure are ready. Existing [OIDC enforcement](../src/worker/auth.ts) can accept previously valid local credentials again when removed. Revoke affected sessions and personal tokens on policy transitions so rollback cannot revive them. Keep REST service accounts separate. See [self-hosting guidance](self-hosting.md#openid-connect-with-mfa).

## Acceptance checks

- Upgrade a password, email-code and OIDC deployment without changing who can sign in. Restart each after UI activation with legacy variables still present.
- Deny workspace owners without instance rights, personal tokens and suspended admins. Inspect public responses, admin responses, logs and audit rows for credential leaks.
- Try failed delivery, wrong admin identity, missing MFA, an edited draft after proof, concurrent activation and a missing encryption key. A failed draft must leave the active method unchanged.
- Exercise invites and closed signup, password recovery, stale callbacks, session and token revocation, and operator rollback on Cloudflare and Docker. Include encrypted settings in the [recovery review](recovery.md).
