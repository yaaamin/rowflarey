import { Hono } from "hono";
import { base64url, createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import type { Env } from "./env";
import { safeNextPath } from "../shared/sign-in";
import { callbackUrl } from "../shared/instance-auth";
import { HttpError, requireUser, type AppContext, type Vars } from "./access";
import { acceptInvite, createAccount, normalEmail, requireVerifiedPasswordOwner } from "./accounts";
import { randomToken, readCookie, sessionCookie, sha256, strongProvider } from "./auth";
import { confirmIdentity, connectorCallback, oidcBindings, proofMethod, publicHost, readDraft } from "./instance-auth";

export const oidc = new Hono<{ Bindings: Env; Variables: Vars }>();
const cookieOptions = "Path=/; HttpOnly; Secure; SameSite=Lax";
const https = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
});
const flow = z.object({ connector: z.string(), link: z.string().optional(), draft: z.uuid().optional(), revision: z.string().optional(),
  verifier: z.string(), nonce: z.string(), next: z.string(), invite: z.string().optional(), started: z.number() });

async function provider(c: AppContext, id: string, draft?: string) {
  const env = oidcBindings(c.env, id, draft ? (await readDraft(c, draft)).settings : c.env.instanceAuth);
  if (!strongProvider(env) || (!env.instanceAuth && id !== "legacy")) throw new HttpError(404, "Not found");
  const index = env.instanceAuth?.connectors.findIndex(item => item.id === id) ?? -1;
  const kind = env.instanceAuth?.connectors[index]?.kind ?? "custom";
  const issuer = https.parse(env.OIDC_ISSUER);
  const callback = env.instanceAuth ? connectorCallback(c) : new URL("/api/auth/oidc/callback", https.parse(env.APP_URL)).href;
  if (!callback) throw new Error("Missing HTTPS deployment origin");
  if (new URL(issuer).search || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) throw new Error("Incomplete OpenID configuration");
  const result = await fetch(issuer.replace(/\/$/, "") + "/.well-known/openid-configuration", { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!result.ok) throw new Error("Discovery failed");
  const metadata = z.object({ issuer: z.literal(issuer), authorization_endpoint: https, token_endpoint: https, jwks_uri: https }).parse(await result.json());
  if (env.instanceAuth) {
    for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) {
      const url = new URL(endpoint);
      if (url.port || !publicHost(url.hostname)) throw new Error("Invalid provider endpoint");
    }
  }
  return { ...metadata, env, index, kind, client: env.OIDC_CLIENT_ID, secret: env.OIDC_CLIENT_SECRET,
    redirect: callbackUrl(callback, id) };
}

function subjectClaims(payload: JWTPayload, client: string, nonce: string) {
  const claims = z.object({ sub: z.string().min(1).max(255), nonce: z.literal(nonce), azp: z.string().optional() }).parse(payload);
  if ((claims.azp !== undefined || Array.isArray(payload.aud) && payload.aud.length > 1) && claims.azp !== client) throw new Error("Wrong client");
  return claims;
}

export function strongClaims(payload: JWTPayload, client: string, nonce: string, acr?: string) {
  const subject = subjectClaims(payload, client, nonce);
  const claims = z.object({ email: z.email().max(254), email_verified: z.literal(true), auth_time: z.number().int(),
    amr: z.array(z.string()).optional(), acr: z.string().optional() }).parse(payload);
  const age = Date.now() / 1000 - claims.auth_time;
  if (age < -30 || age > 300 || !(acr ? claims.acr === acr : claims.amr?.includes("mfa"))) throw new Error("Strong authentication required");
  return { ...subject, ...claims };
}

// Only Google-managed addresses can establish a new identity by email. Microsoft identities
// and third-party Google addresses need an explicit connection from a signed-in account.
export function googleAddress(payload: JWTPayload) {
  const email = z.email().max(254).safeParse(payload.email);
  if (!email.success || payload.email_verified !== true) return "";
  const address = normalEmail(email.data);
  return address.endsWith("@gmail.com") || (typeof payload.hd === "string" && !!payload.hd) ? address : "";
}

function browserUser(c: AppContext) {
  const actor = requireUser(c);
  if (!c.get("sessionId") || c.get("via") !== "session") throw new HttpError(403, "Sign in with a browser first.");
  return actor;
}

oidc.get("/connections", async c => {
  c.header("Cache-Control", "private, no-store");
  const actor = browserUser(c);
  const providers = c.env.instanceAuth?.connectors.filter(item => item.kind !== "custom") ?? [];
  if (!providers.length) return c.json({ providers: [] });
  const links = await c.env.DB.prepare("SELECT issuer FROM oidc_links WHERE user_id=?").bind(actor.id).all<{issuer: string}>();
  return c.json({ method: (await proofMethod(c.env, actor.id)).method,
    providers: providers.map(({ id, label, issuer }) => ({ id, label, linked: links.results.some(row => row.issuer === issuer) })) });
});

oidc.post("/connect", async c => {
  browserUser(c);
  const body = z.object({ id: z.uuid(), credential: z.string().max(1024) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success || !c.env.instanceAuth?.connectors.some(item => item.id === body.data.id && item.kind !== "custom")) throw new HttpError(400, "Choose a social provider.");
  await confirmIdentity(c, body.data.credential);
  return start(c, body.data.id, true);
});

const cookie = (id: string) => id === "legacy" ? "__Host-rf_oidc" : `__Host-rf_oidc_${id}`;
oidc.get("/start", c => start(c, c.req.query("connector") ?? "legacy", false));

async function start(c: AppContext, connector: string, linking: boolean) {
  c.header("Cache-Control", "no-store");
  const draft = linking ? undefined : c.req.query("draft");
  try {
    const p = await provider(c, connector, draft);
    const link = linking ? await sha256(c.get("sessionId")!) : undefined;
    const data = { connector, link, draft, revision: p.env.instanceAuth?.revision, verifier: randomToken(), nonce: randomToken(),
      next: safeNextPath(c.req.query("next")), invite: c.req.query("invite"), started: Date.now() };
    const encoded = base64url.encode(JSON.stringify(data));
    if (encoded.length > 3500) throw new Error("Sign-in request too large");
    const url = new URL(p.authorization_endpoint);
    const params = { response_type: "code", client_id: p.client, redirect_uri: p.redirect, scope: "openid email", prompt: p.kind === "custom" ? "login" : "select_account",
      state: await sha256(encoded), nonce: data.nonce, code_challenge: await sha256(data.verifier), code_challenge_method: "S256" };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (p.kind === "custom") url.searchParams.set("max_age", "0");
    if (p.env.OIDC_MFA_ACR) url.searchParams.set("acr_values", p.env.OIDC_MFA_ACR);
    c.header("Set-Cookie", `${cookie(connector)}=${encoded}; ${cookieOptions}; Max-Age=300`);
    return linking ? c.json({ url: url.href }) : c.redirect(url.href);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (linking) throw new HttpError(400, "Provider unavailable. Try again later.");
    return draft ? c.text("OpenID discovery failed. Check the issuer and try again.", 400) : c.redirect("/login?error=unavailable");
  }
}

oidc.get("/callback", c => finish(c, "legacy"));
oidc.get("/callback/:connector", c => {
  const id = z.uuid().safeParse(c.req.param("connector"));
  if (!id.success) throw new HttpError(404, "Not found");
  return finish(c, id.data);
});

async function finish(c: AppContext, connector: string) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Set-Cookie", `${cookie(connector)}=; ${cookieOptions}; Max-Age=0`);
  const encoded = readCookie(c.req.raw, cookie(connector));
  const code = c.req.query("code");
  if (!encoded || !code || await sha256(encoded) !== c.req.query("state")) return c.redirect("/login?error=expired");
  let testing = false;
  try {
    const data = flow.parse(JSON.parse(new TextDecoder().decode(base64url.decode(encoded))));
    if (Date.now() - data.started > 300000 || data.connector !== connector) return c.redirect("/login?error=expired");
    testing = !!data.draft;
    const p = await provider(c, connector, data.draft);
    if (p.env.instanceAuth?.revision !== data.revision) throw new Error("Provider changed");
    const result = await fetch(p.token_endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ code, grant_type: "authorization_code", client_id: p.client, client_secret: p.secret, redirect_uri: p.redirect, code_verifier: data.verifier }) });
    if (!result.ok) throw new Error("Exchange failed");
    const { id_token } = z.object({ id_token: z.string() }).parse(await result.json());
    const { payload } = await jwtVerify(id_token, createRemoteJWKSet(new URL(p.jwks_uri)), {
      issuer: p.issuer, audience: p.client, algorithms: ["RS256", "ES256"], requiredClaims: ["exp", "iat"], maxTokenAge: "5m", clockTolerance: 10,
    });
    const strong = p.kind === "custom" ? strongClaims(payload, p.client, data.nonce, p.env.OIDC_MFA_ACR) : null;
    const { sub } = strong ?? subjectClaims(payload, p.client, data.nonce);
    const db = c.env.DB;
    if (data.draft) {
      if (p.index < 0 || (strong && normalEmail(strong.email) !== c.get("user")?.email)) throw new Error("Wrong administrator");
      const test = await db.prepare(`UPDATE instance_auth_drafts SET oidc_verified=oidc_verified & ? WHERE id=? AND session_id=? AND expires_at>?`)
        .bind(~(2 << p.index), data.draft, c.get("sessionId")!, Date.now()).run();
      if (!test.meta.changes) throw new Error("Draft changed");
      return c.text("Connector verified. Close this tab and return to the original settings tab.");
    }
    const linked = await db.prepare("SELECT user_id FROM oidc_links WHERE issuer=? AND subject=?").bind(p.issuer, sub).first<string>("user_id");
    if (data.link) {
      const actor = browserUser(c);
      if (strong || data.link !== await sha256(c.get("sessionId")!)) throw new Error("Session changed");
      const saved = await db.prepare(`INSERT OR IGNORE INTO oidc_links(issuer,subject,user_id) SELECT ?,?,? WHERE EXISTS
        (SELECT 1 FROM instance_auth WHERE revision=?) AND EXISTS (SELECT 1 FROM sessions WHERE id=? AND user_id=? AND expires_at>?)`)
        .bind(p.issuer, sub, actor.id, data.revision!, c.get("sessionId")!, actor.id, Date.now()).run();
      if (!saved.meta.changes && linked !== actor.id) return c.text("This identity or account is already connected. Return to Account settings.", 409);
      return c.redirect("/settings/account");
    }
    const email = strong ? normalEmail(strong.email) : p.kind === "google" ? googleAddress(payload) : "";
    if (!linked && !email) return c.redirect("/login?error=connect");
    const existing = linked && !strong ? linked : await db.prepare("SELECT id FROM users WHERE email=?").bind(email).first<string>("id");
    if (linked && linked !== existing) throw new Error("Identity mismatch");
    if (existing && (!linked || strong)) await requireVerifiedPasswordOwner(p.env, existing);
    const user = existing ?? await createAccount(c.env, { email, verified: true, invite: data.invite });
    const token = randomToken();
    const sid = await sha256(token);
    const now = Date.now();
    const expires = now + 8 * 3600000;
    const revision = data.revision ?? null;
    const [, session] = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO oidc_links(issuer,subject,user_id) SELECT ?,?,? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM instance_auth WHERE revision=?)`)
        .bind(p.issuer, sub, user, revision, revision),
      db.prepare(`INSERT INTO sessions(id,user_id,expires_at,method) SELECT ?, user_id, ?, 'oidc' FROM oidc_links
        WHERE issuer=? AND subject=? AND user_id=? AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id=?)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM instance_auth WHERE revision=?))`)
        .bind(sid, expires, p.issuer, sub, user, user, revision, revision),
      ...(strong ? [db.prepare("INSERT INTO strong_sessions SELECT ?,?,? WHERE changes()=1").bind(sid, strongProvider(p.env), strong.auth_time * 1000)] : []),
      db.prepare("INSERT INTO enterprise_events SELECT ?,?, 'oidc.login', NULL, ? WHERE changes()=1").bind(crypto.randomUUID(), user, now),
      db.prepare("UPDATE users SET email_verified_at=? WHERE id=? AND email=? AND email_verified_at IS NULL AND changes()=1").bind(now, user, email),
    ]);
    if (!session.meta.changes) throw new Error("Identity not available");
    if (existing && data.invite) await acceptInvite(c.env, data.invite, user);
    c.header("Set-Cookie", sessionCookie(token, expires, true), { append: true });
    return c.redirect(safeNextPath(data.next));
  } catch {
    return testing ? c.text("Connector test failed. Check your account, provider claims and client settings.", 400) : c.redirect("/login?error=oidc");
  }
}
