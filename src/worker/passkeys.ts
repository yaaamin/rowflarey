// Passkeys: WebAuthn discoverable credentials for password and email-code accounts.
// Where the deployment enforces OpenID Connect, the identity provider handles passkeys, so every route answers 404.
import { Hono } from "hono";
import { z } from "zod";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { Env } from "./env";
import { HttpError, requireUser, type AppContext, type Vars } from "./access";
import { acceptInvite, checkInvite, sessionHeader } from "./accounts";
import { instanceMailer, passkeyMail } from "./account-mail";
import { sha256, strongProvider } from "./auth";
import { confirmIdentity, proofMethod } from "./instance-auth";
import { productName } from "../shared/product";

export const passkeys = new Hono<{ Bindings: Env; Variables: Vars }>();

const CHALLENGE_TTL = 300_000;
const MAX_PASSKEYS = 20;
/** Unused sign-in challenges kept at once; anonymous visitors create them. */
const MAX_OPEN_LOGINS = 1000;
/** How long "Not now" hides the passkey prompt. */
export const PROMPT_SNOOZE = 14 * 86_400_000;
/** EdDSA, ES256 and RS256 cover current platform authenticators and security keys. */
const ALGORITHMS = [-8, -7, -257];

type Purpose = "login" | "register" | "confirm";
interface PasskeyRow { id: string; user_id: string; public_key: string; counter: number; transports: string }

const credentialJson = z.looseObject({
  id: z.string().min(1).max(1400),
  rawId: z.string().min(1).max(1400),
  type: z.literal("public-key"),
  response: z.looseObject({}),
});
const passkeyName = z.string().trim().min(1).max(60).regex(/^[^\r\n]*$/);

passkeys.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  if (strongProvider(c.env)) throw new HttpError(404, "Not found");
  await next();
});

/** The relying party is the app's own origin: APP_URL when set, else the request's origin. */
function relyingParty(c: AppContext) {
  const url = new URL(c.env.APP_URL || c.req.url);
  return { origin: url.origin, rpID: url.hostname };
}

const isSecure = (c: AppContext) => new URL(c.req.url).protocol === "https:" || /^https:/i.test(c.env.APP_URL ?? "");

function browserUser(c: AppContext) {
  const user = requireUser(c);
  if (c.get("via") !== "session" || !c.get("sessionId")) throw new HttpError(403, "A browser session is required");
  return user;
}

async function parse<T extends z.ZodType>(c: AppContext, schema: T, message: string): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, message);
  return parsed.data;
}

async function saveChallenge(env: Env, challenge: string, purpose: Purpose, session: string | null) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO webauthn_challenges (id, purpose, session_id, expires_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(challenge), purpose, session, now + CHALLENGE_TTL),
  ]);
}

/** Uses up a challenge once, only for the purpose and session it was issued to. */
function consume(env: Env, purpose: Purpose, session: string | null) {
  return async (challenge: string) => !!(await env.DB.prepare(`DELETE FROM webauthn_challenges
    WHERE id = ? AND purpose = ? AND expires_at > ? AND session_id IS ? RETURNING id`)
    .bind(await sha256(challenge), purpose, Date.now(), session).first());
}

const failed = () => new HttpError(400, "The passkey check did not work. Try again.");

async function verifyAssertion(c: AppContext, response: AuthenticationResponseJSON, row: PasskeyRow, purpose: Purpose, session: string | null) {
  const rp = relyingParty(c);
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response, expectedChallenge: consume(c.env, purpose, session), expectedOrigin: rp.origin, expectedRPID: rp.rpID,
      credential: { id: row.id, publicKey: isoBase64URL.toBuffer(row.public_key), counter: row.counter, transports: JSON.parse(row.transports) },
      requireUserVerification: true,
    });
  } catch {
    throw failed();
  }
  if (!result.verified) throw failed();
  const { newCounter, credentialBackedUp } = result.authenticationInfo;
  // The counter guard also refuses a second, concurrent use of the same assertion.
  const updated = await c.env.DB.prepare("UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ? AND counter = ?")
    .bind(newCounter, credentialBackedUp ? 1 : 0, Date.now(), row.id, row.counter).run();
  if (!updated.meta.changes) throw failed();
}

function userPasskeys(env: Env, userId: string) {
  return env.DB.prepare("SELECT id, transports FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(userId)
    .all<{ id: string; transports: string }>().then(r => r.results);
}

function notify(c: AppContext, email: string, change: "added" | "removed", name: string) {
  const mailer = instanceMailer(c.env);
  if (mailer) c.executionCtx.waitUntil(mailer(passkeyMail(email, change, name)).catch(() => console.error("passkey email failed")));
}

/** Whether to ask this session to add a passkey: a password or code sign-in, no passkey yet, and no "Not now" in the last 14 days. */
export async function passkeyPrompt(env: Env, sessionId: string | undefined): Promise<boolean> {
  if (!sessionId || strongProvider(env)) return false;
  return !!(await env.DB.prepare(`SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.method IN ('password', 'code') AND (u.passkey_nudge_at IS NULL OR u.passkey_nudge_at <= ?)
    AND NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = u.id)`).bind(sessionId, Date.now() - PROMPT_SNOOZE).first());
}

// ---------- sign-in ----------

passkeys.post("/login/options", async c => {
  const now = Date.now();
  const open = await c.env.DB.prepare("SELECT count(*) n FROM webauthn_challenges WHERE purpose = 'login' AND expires_at > ?").bind(now).first<number>("n");
  if ((open ?? 0) >= MAX_OPEN_LOGINS) throw new HttpError(429, "Too many sign-in attempts. Try again in a few minutes.");
  // No allowCredentials: the browser offers the passkeys it holds for this site, so no email is needed.
  const options = await generateAuthenticationOptions({ rpID: relyingParty(c).rpID, userVerification: "required" });
  await saveChallenge(c.env, options.challenge, "login", null);
  return c.json(options);
});

passkeys.post("/login/verify", async c => {
  const { response, invite } = await parse(c, z.object({ response: credentialJson, invite: z.string().max(128).optional() }), "Passkey sign-in failed. Try again.");
  // A bad invite is refused before the challenge is used up.
  if (invite) await checkInvite(c.env, invite);
  const row = await c.env.DB.prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ?").bind(response.id).first<PasskeyRow>();
  if (!row) throw new HttpError(400, "This passkey is not registered here. Sign in another way, or remove it from your device.");
  const handle = (response.response as { userHandle?: unknown }).userHandle;
  if (handle !== undefined && handle !== null && (typeof handle !== "string" || isoBase64URL.toUTF8String(handle) !== row.user_id)) throw failed();
  await verifyAssertion(c, response as unknown as AuthenticationResponseJSON, row, "login", null);
  // The session insert refuses suspended accounts and changed sign-in settings.
  const cookie = await sessionHeader(c.env, row.user_id, isSecure(c), "passkey");
  if (invite) await acceptInvite(c.env, invite, row.user_id);
  c.header("Set-Cookie", cookie);
  return c.json({ ok: true });
});

// ---------- the signed-in account's passkeys ----------

passkeys.get("/", async c => {
  const user = browserUser(c);
  const [list, account] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(user.id),
    c.env.DB.prepare("SELECT password_hash IS NOT NULL AS password FROM users WHERE id = ?").bind(user.id),
  ]);
  const rows = list.results as { id: string; name: string; created_at: number; last_used_at: number | null; backed_up: number }[];
  return c.json({
    passkeys: rows.map(r => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, synced: !!r.backed_up })),
    password: !!(account.results[0] as { password?: number } | undefined)?.password,
    method: (await proofMethod(c.env, user.id)).method,
  });
});

passkeys.post("/register/options", async c => {
  const user = browserUser(c);
  const { credential } = await parse(c, z.object({ credential: z.string().min(1).max(1024) }), "Confirm your identity first.");
  await confirmIdentity(c, credential);
  const existing = await userPasskeys(c.env, user.id);
  if (existing.length >= MAX_PASSKEYS) throw new HttpError(400, `An account can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
  const options = await generateRegistrationOptions({
    rpName: productName, rpID: relyingParty(c).rpID, userName: user.email, userDisplayName: user.name,
    userID: new TextEncoder().encode(user.id), attestationType: "none",
    excludeCredentials: existing.map(row => ({ id: row.id, transports: JSON.parse(row.transports) })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    supportedAlgorithmIDs: ALGORITHMS,
  });
  await saveChallenge(c.env, options.challenge, "register", c.get("sessionId")!);
  return c.json(options);
});

passkeys.post("/register", async c => {
  const user = browserUser(c);
  const session = c.get("sessionId")!;
  const body = await parse(c, z.object({ response: credentialJson, name: passkeyName.optional() }), "The passkey could not be added. Try again.");
  const rp = relyingParty(c);
  let info;
  try {
    const result = await verifyRegistrationResponse({
      response: body.response as unknown as RegistrationResponseJSON, expectedChallenge: consume(c.env, "register", session),
      expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!result.verified) throw new Error("Not verified");
    info = result.registrationInfo;
  } catch {
    throw new HttpError(400, "The passkey could not be added. Try again.");
  }
  const name = body.name ?? "Passkey";
  const now = Date.now();
  const { credential, credentialBackedUp } = info;
  const saved = await c.env.DB.prepare(`INSERT INTO passkeys (id, user_id, public_key, counter, transports, backed_up, name, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?)
    AND (SELECT count(*) FROM passkeys WHERE user_id = ?) < ? ON CONFLICT(id) DO NOTHING`)
    .bind(credential.id, user.id, isoBase64URL.fromBuffer(credential.publicKey), credential.counter, JSON.stringify(credential.transports ?? []),
      credentialBackedUp ? 1 : 0, name, now, session, user.id, now, user.id, MAX_PASSKEYS).run();
  if (!saved.meta.changes) throw new HttpError(409, "This passkey is already registered, or the account has the most passkeys allowed.");
  notify(c, user.email, "added", name);
  return c.json({ id: credential.id, name, createdAt: now, lastUsedAt: null, synced: credentialBackedUp }, 201);
});

passkeys.patch("/:id", async c => {
  const user = browserUser(c);
  const { name } = await parse(c, z.object({ name: passkeyName }), "Enter a name of up to 60 characters.");
  const r = await c.env.DB.prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?").bind(name, c.req.param("id"), user.id).run();
  if (!r.meta.changes) throw new HttpError(404, "Passkey not found");
  return c.json({ ok: true });
});

passkeys.delete("/:id", async c => {
  const user = browserUser(c);
  const row = await c.env.DB.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ? RETURNING name").bind(c.req.param("id"), user.id).first<{ name: string }>();
  if (!row) throw new HttpError(404, "Passkey not found");
  notify(c, user.email, "removed", row.name);
  return c.json({ ok: true });
});

// ---------- confirming identity with a passkey before a sensitive change ----------

passkeys.post("/confirm/options", async c => {
  const user = browserUser(c);
  const rows = await userPasskeys(c.env, user.id);
  if (!rows.length) throw new HttpError(400, "Add a passkey first.");
  const options = await generateAuthenticationOptions({
    rpID: relyingParty(c).rpID, userVerification: "required",
    allowCredentials: rows.map(row => ({ id: row.id, transports: JSON.parse(row.transports) })),
  });
  await saveChallenge(c.env, options.challenge, "confirm", c.get("sessionId")!);
  return c.json(options);
});

passkeys.post("/confirm", async c => {
  const user = browserUser(c);
  const session = c.get("sessionId")!;
  const { response } = await parse(c, z.object({ response: credentialJson }), "The passkey check did not work. Try again.");
  const row = await c.env.DB.prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ? AND user_id = ?")
    .bind(response.id, user.id).first<PasskeyRow>();
  if (!row) throw new HttpError(400, "Use a passkey of this account.");
  await verifyAssertion(c, response as unknown as AuthenticationResponseJSON, row, "confirm", session);
  const now = Date.now();
  await c.env.DB.prepare(`INSERT INTO passkey_confirmations (session_id, verified_at) VALUES (?, ?)
    ON CONFLICT(session_id) DO UPDATE SET verified_at = excluded.verified_at`).bind(session, now).run();
  return c.json({ ok: true, expiresAt: now + 300_000 });
});

// ---------- the prompt after a password or code sign-in ----------

passkeys.post("/prompt/snooze", async c => {
  const user = browserUser(c);
  await c.env.DB.prepare("UPDATE users SET passkey_nudge_at = ? WHERE id = ?").bind(Date.now(), user.id).run();
  return c.json({ ok: true });
});
