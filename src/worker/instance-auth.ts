import { Hono } from "hono";
import { z } from "zod";
import { googleIssuer, type AuthDraft, type AuthEditor, type AuthForm } from "../shared/instance-auth";
import { HttpError, type AppContext, type Vars } from "./access";
import { instanceMailer } from "./account-mail";
import { freshPasskeyProof, randomToken, sha256, strongProvider, verifyPassword } from "./auth";
import { isPrivateHost } from "./auto/http";
import { checkCode, emailAuthMode } from "./email-code";
import type { Env } from "./env";
import { requireInstanceAdmin } from "./instance";
import { decryptSecret, encryptSecret } from "./secrets";

const text = z.string().trim().max(512).regex(/^[^\r\n]*$/);
const connector = z.strictObject({
  id: z.union([z.uuid(), z.literal("legacy")]), kind: z.enum(["google", "microsoft", "custom"]),
  label: text.min(1).max(60), issuer: text, client: text.min(1), acr: text, clientSecret: z.string().max(4096),
});
const config = z.strictObject({
  revision: text, password: z.boolean(), code: z.boolean(), mail: z.enum(["deployment", "off", "resend", "smtp"]),
  from: text, host: text, security: z.enum(["starttls", "tls"]), username: text,
  connectors: z.array(connector).max(12), mailSecret: z.string().max(4096),
});
export type ActiveAuth = z.infer<typeof config>;
const draftInput = config.extend({ credential: z.string().max(1024) });
const confirmation = z.strictObject({ id: z.uuid(), token: z.string().max(100) });
const ttl = 300_000;

export async function resolveAuth(env: Env): Promise<Env> {
  if (env.instanceAuth || strongProvider(env)) return env;
  const row = await env.DB.prepare("SELECT revision, secret_enc FROM instance_auth WHERE id=1").first<{revision: string; secret_enc: string}>();
  if (!row) return env;
  const settings = await decode(env, row.secret_enc);
  if (settings.revision !== row.revision) throw new Error("Invalid sign-in settings revision");
  return { ...env, instanceAuth: settings };
}

async function decode(env: Env, encrypted: string) {
  if (!env.SECRET_KEY) throw new Error("Missing credential key");
  const raw = JSON.parse(await decryptSecret(env.SECRET_KEY, encrypted));
  if (typeof raw.oidc === "boolean") {
    const { oidc, issuer, client, acr, clientSecret, ...rest } = raw;
    return config.parse({ ...rest, connectors: oidc ? [{ id: "legacy", kind: "custom", label: "OpenID Connect", issuer, client, acr, clientSecret }] : [] });
  }
  return config.parse(raw);
}

export function publicHost(host: string) {
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/i.test(host) && !isPrivateHost(host) && !/\.(local|internal)$/i.test(host);
}

export function connectorCallback(c: AppContext) {
  // Only the fixed local development origins can work without a deployment origin.
  const origin = c.env.APP_URL || new URL(c.req.url).origin;
  const local = origin === "http://localhost:5173" || origin === "http://localhost:8787";
  if (!local && !c.env.APP_URL?.startsWith("https://")) return "";
  return new URL("/api/auth/oidc/callback", origin).href;
}

export function oidcBindings(env: Env, id: string, settings = env.instanceAuth): Env {
  if (!settings) return env;
  const selected = settings.connectors.find(item => item.id === id);
  if (!selected) throw new HttpError(404, "Unknown sign-in provider");
  return { ...env, instanceAuth: settings, OIDC_ISSUER: selected.issuer, OIDC_CLIENT_ID: selected.client,
    OIDC_CLIENT_SECRET: selected.clientSecret, OIDC_MFA_ACR: selected.acr };
}

function form(env: Env): AuthForm {
  if (env.instanceAuth) {
    const { mailSecret, connectors, ...visible } = env.instanceAuth;
    return { ...visible, connectors: connectors.map(({ clientSecret, ...item }) => item) };
  }
  const code = emailAuthMode(env) === "code";
  return { revision: "", password: !code, code, mail: "deployment", from: "", host: "", security: "starttls", username: "",
    connectors: [] };
}

export async function proofMethod(env: Env, user: string) {
  if (strongProvider(env)) return { method: "oidc" as const, hash: null };
  const current = form(env);
  const hash = current.password && await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(user).first<string>("password_hash");
  if (hash) return { method: "password" as const, hash };
  return { method: current.code ? "code" as const : "oidc" as const, hash: null };
}

function prepare(c: AppContext, next: ActiveAuth) {
  const old = c.env.instanceAuth;
  if (next.revision !== (old?.revision ?? "")) throw new HttpError(409, "Settings changed. Reload this page.");
  if (!next.password && !next.code) throw new HttpError(400, "Keep a password or email code sign-in method.");
  if (next.mail !== "smtp") { next.host = next.username = ""; next.security = "starttls"; }
  if (next.mail === "smtp" || next.mail === "resend") {
    if (!z.email().safeParse(next.from).success) throw new HttpError(400, "Enter a valid sender address.");
    if (next.mail === "smtp" && (!publicHost(next.host) || !next.username)) throw new HttpError(400, "Enter a public SMTP hostname and username.");
    if (old?.mail === next.mail && old.host === next.host && old.username === next.username && old.security === next.security) next.mailSecret ||= old.mailSecret;
    if (!next.mailSecret) throw new HttpError(400, "Enter the mail provider credential.");
  } else next.mailSecret = next.from = "";
  const ids = new Set<string>(), issuers = new Set<string>(), labels = new Set<string>();
  for (const item of next.connectors) {
    const previous = old?.connectors.find(c => c.id === item.id);
    const url = URL.canParse(item.issuer) ? new URL(item.issuer) : null;
    if (!connectorCallback(c) || !url || url.protocol !== "https:" || !publicHost(url.hostname) || url.port || url.search || url.hash || url.username || url.password) {
      throw new HttpError(400, "Use a public HTTPS issuer and an HTTPS deployment origin.");
    }
    if (item.kind === "google" && item.issuer !== googleIssuer) throw new HttpError(400, "Invalid Google issuer.");
    if (item.kind === "microsoft" && !/^https:\/\/login\.microsoftonline\.com\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/v2\.0$/.test(item.issuer)) {
      throw new HttpError(400, "Enter the Microsoft Entra directory tenant ID, not common or organizations.");
    }
    if ((item.id === "legacy" && !previous) || (previous && (previous.kind !== item.kind || previous.issuer !== item.issuer))) {
      throw new HttpError(400, "Remove the connector and add a new one to change its issuer.");
    }
    if (ids.has(item.id) || issuers.has(item.issuer) || labels.has(item.label.toLowerCase())) throw new HttpError(400, "Each connector needs a different name and issuer.");
    ids.add(item.id); issuers.add(item.issuer); labels.add(item.label.toLowerCase());
    if (item.kind !== "custom") item.acr = "";
    if (previous?.client === item.client) item.clientSecret ||= previous.clientSecret;
    if (!item.clientSecret) throw new HttpError(400, `Enter the client secret for ${item.label}.`);
  }
  next.revision = crypto.randomUUID();
  return next;
}

function revoke(env: Env, next: ActiveAuth) {
  const old = form(env);
  return (old.password && !next.password) || (old.code && !next.code) || old.connectors.some(item => !next.connectors.some(c => c.id === item.id && c.client === item.client && c.acr === item.acr));
}

export const authSettings = new Hono<{ Bindings: Env; Variables: Vars }>();
authSettings.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await requireInstanceAdmin(c);
  if (c.req.method !== "GET" && (strongProvider(c.env) || !c.env.SECRET_KEY)) throw new HttpError(403, "Authentication settings are deployment controlled.");
  await next();
});

authSettings.get("/", async c => {
  const data: AuthEditor = { settings: form(c.env), locked: !!strongProvider(c.env), hasKey: !!c.env.SECRET_KEY,
    callback: connectorCallback(c), credential: (await proofMethod(c.env, c.get("user")!.id)).method };
  return c.json(data);
});

export async function confirmIdentity(c: AppContext, credential: string) {
  const actor = c.get("user")!;
  const session = c.get("sessionId")!;
  const db = c.env.DB;
  // A passkey confirmed through /api/auth/passkeys/confirm stands in for the password or code.
  if (credential === "passkey") {
    if (!(await freshPasskeyProof(c.env, session))) throw new HttpError(403, "Confirm with your passkey again.");
    return { method: "passkey" as const, hash: null };
  }
  const proof = await proofMethod(c.env, actor.id);
  const valid = proof.method === "password" ? await verifyPassword(credential, proof.hash)
    : proof.method === "code" ? await checkCode(c.env, actor.email, credential)
    : await db.prepare("SELECT 1 FROM strong_sessions WHERE session_id=? AND verified_at>?").bind(session, Date.now() - ttl).first();
  if (!valid) throw new HttpError(403, "Confirm your current sign-in method first.");
  return proof;
}

authSettings.post("/draft", async c => {
  const parsed = draftInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "Check the sign-in settings.");
  const { credential, ...input } = parsed.data;
  const actor = c.get("user")!;
  const session = c.get("sessionId")!;
  const db = c.env.DB;
  const proof = await confirmIdentity(c, credential);
  const next = prepare(c, { ...input });
  if (!next.code && proof.method !== "password") {
    throw new HttpError(400, "Keep email codes enabled until you have confirmed your password.");
  }
  if (!next.password && await db.prepare(`SELECT 1 FROM users WHERE id<>? AND password_hash IS NOT NULL AND email_verified_at IS NULL`).bind(actor.id).first()) {
    throw new HttpError(400, "Keep passwords enabled until other password accounts verify their email addresses.");
  }
  const mailer = instanceMailer({ ...c.env, instanceAuth: next });
  if (!mailer && next.password && !next.code && await db.prepare("SELECT 1 FROM users WHERE password_hash IS NULL").first()) {
    throw new HttpError(400, "Keep account mail available so users without passwords can set one through password reset.");
  }
  if (!mailer && (next.code || next.mail === "resend" || next.mail === "smtp")) throw new HttpError(400, "Configure account mail before enabling codes.");
  const testMail = !!mailer;
  const token = testMail ? randomToken(16) : "";
  const sealed = await encryptSecret(c.env.SECRET_KEY!, JSON.stringify(next));
  const now = Date.now();
  // The low bit marks a valid draft. Each changed connector adds one pending test bit.
  const tests: string[] = [];
  let mask = 1;
  next.connectors.forEach((item, i) => {
    const previous = c.env.instanceAuth?.connectors.find(old => old.id === item.id);
    if (previous?.client === item.client && previous.clientSecret === item.clientSecret && previous.acr === item.acr) return;
    tests.push(item.id);
    mask |= 2 << i;
  });
  const result = await db.prepare(`INSERT INTO instance_auth_drafts VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(session_id) DO UPDATE SET id=excluded.id,revision=excluded.revision,secret_enc=excluded.secret_enc,
    expires_at=excluded.expires_at,mail_hash=excluded.mail_hash,oidc_verified=excluded.oidc_verified
    WHERE instance_auth_drafts.expires_at <= ?`)
    .bind(session, next.revision, input.revision, sealed, now + ttl, await sha256(token), mask, now + ttl - 10000).run();
  if (!result.meta.changes) throw new HttpError(429, "Wait ten seconds before testing again.");
  if (testMail) {
    try { await mailer!({ to: actor.email, subject: "Confirm account mail settings", body: `Paste this confirmation into the authentication settings within five minutes: ${token}` }); }
    catch { throw new HttpError(400, "The test email failed. Check the sender and credentials."); }
  }
  return c.json({ id: next.revision, testMail, tests, revoke: revoke(c.env, next) } satisfies AuthDraft);
});

export async function readDraft(c: AppContext, id: string) {
  await requireInstanceAdmin(c);
  if (strongProvider(c.env)) throw new HttpError(403, "Deployment controlled");
  const row = await c.env.DB.prepare(`SELECT secret_enc, mail_hash, oidc_verified FROM instance_auth_drafts
    WHERE session_id=? AND id=? AND revision=? AND expires_at>?`).bind(c.get("sessionId")!, id, form(c.env).revision, Date.now())
    .first<{secret_enc: string; mail_hash: string; oidc_verified: number}>();
  if (!row) throw new HttpError(409, "The draft expired or changed. Test again.");
  return { ...row, settings: await decode(c.env, row.secret_enc) };
}

authSettings.post("/activate", async c => {
  const parsed = confirmation.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "Invalid confirmation.");
  const { id, token } = parsed.data;
  const row = await readDraft(c, id);
  if (row.mail_hash !== await sha256(token.trim())) throw new HttpError(400, "Paste the confirmation from your test email.");
  if (row.oidc_verified !== 1) {
    const pending = row.settings.connectors.filter((_, i) => row.oidc_verified & (2 << i)).map(item => item.label);
    throw new HttpError(400, `Complete the sign-in tests for ${pending.join(", ") || "this draft"}.`);
  }
  const actor = c.get("user")!.id;
  const db = c.env.DB;
  const now = Date.now();
  const next = row.settings;
  const methods = JSON.stringify({ password: next.password, code: next.code, connectors: next.connectors.map(item => item.id), mail: next.mail });
  const audit = crypto.randomUUID();
  const won = "EXISTS (SELECT 1 FROM instance_auth_audit WHERE id=?)";
  const verified = !!token.trim();
  const [saved] = await db.batch([
    db.prepare(`INSERT INTO instance_auth SELECT 1,d.id,d.secret_enc FROM instance_auth_drafts d
      JOIN sessions s ON s.id=d.session_id JOIN instance_admins a ON a.user_id=s.user_id
      WHERE d.id=? AND s.id=? AND s.user_id=? AND s.expires_at>? AND d.expires_at>? AND d.oidc_verified=1
      AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id=s.user_id)
      AND (?=1 OR NOT EXISTS (SELECT 1 FROM users WHERE id<>s.user_id AND password_hash IS NOT NULL AND email_verified_at IS NULL))
      AND d.revision=coalesce((SELECT revision FROM instance_auth WHERE id=1),'')
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, secret_enc=excluded.secret_enc`)
      .bind(id, c.get("sessionId")!, actor, now, now, Number(next.password)),
    db.prepare("INSERT INTO instance_auth_audit SELECT ?,?,?,? WHERE changes()=1").bind(audit, actor, now, methods),
    db.prepare(`UPDATE users SET email_verified_at=coalesce(email_verified_at,?) WHERE id=? AND ?=1 AND ${won}`)
      .bind(now, actor, Number(verified), audit),
    ...["instance_auth_drafts", "email_codes", "email_tokens", ...(revoke(c.env, next) ? ["sessions", "api_tokens"] : [])]
      .map(table => db.prepare(`DELETE FROM ${table} WHERE ${won}`).bind(audit)),
  ]);
  if (!saved.meta.changes) throw new HttpError(409, "Settings changed. Reload this page.");
  return c.json({ ok: true });
});
