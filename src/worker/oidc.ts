import { Hono } from "hono";
import { base64url, createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { safeNextPath } from "../shared/sign-in";
import { HttpError, type Vars } from "./access";
import { acceptInvite, createAccount, normalEmail } from "./accounts";
import { randomToken, readCookie, sessionCookie, sha256, strongProvider } from "./auth";
import type { Env } from "./env";

export const oidc = new Hono<{ Bindings: Env; Variables: Vars }>();
const cookie = "__Host-rf_oidc";
const cookieOptions = "Path=/; HttpOnly; Secure; SameSite=Lax";
const https = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
});
const flow = z.object({ verifier: z.string(), nonce: z.string(), next: z.string(), invite: z.string().optional(), started: z.number() });

async function provider(env: Env) {
  const issuer = https.parse(env.OIDC_ISSUER);
  const origin = https.parse(env.APP_URL);
  if (new URL(issuer).search || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) throw new Error("Incomplete OpenID configuration");
  const result = await fetch(issuer.replace(/\/$/, "") + "/.well-known/openid-configuration", { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!result.ok) throw new Error("Discovery failed");
  const metadata = z.object({ issuer: z.literal(issuer), authorization_endpoint: https, token_endpoint: https, jwks_uri: https }).parse(await result.json());
  return { ...metadata, client: env.OIDC_CLIENT_ID, secret: env.OIDC_CLIENT_SECRET, redirect: new URL("/api/auth/oidc/callback", origin).href };
}

export function strongClaims(payload: JWTPayload, client: string, nonce: string, acr?: string) {
  const claims = z.object({ sub: z.string().min(1).max(255), email: z.email().max(254), email_verified: z.literal(true),
    nonce: z.literal(nonce), auth_time: z.number().int(), azp: z.string().optional(), amr: z.array(z.string()).optional(), acr: z.string().optional() }).parse(payload);
  const age = Date.now() / 1000 - claims.auth_time;
  if (age < -30 || age > 300 || (claims.azp !== undefined || Array.isArray(payload.aud) && payload.aud.length > 1) && claims.azp !== client ||
      !(acr ? claims.acr === acr : claims.amr?.includes("mfa"))) throw new Error("Strong authentication required");
  return claims;
}

oidc.get("/start", async c => {
  c.header("Cache-Control", "no-store");
  if (!strongProvider(c.env)) throw new HttpError(404, "Not found");
  try {
    const p = await provider(c.env);
    const data = { verifier: randomToken(), nonce: randomToken(), next: safeNextPath(c.req.query("next")), invite: c.req.query("invite"), started: Date.now() };
    const encoded = base64url.encode(JSON.stringify(data));
    if (encoded.length > 3500) throw new Error("Sign-in request too large");
    const url = new URL(p.authorization_endpoint);
    const params = { response_type: "code", client_id: p.client, redirect_uri: p.redirect, scope: "openid email", prompt: "login", max_age: "0",
      state: await sha256(encoded), nonce: data.nonce, code_challenge: await sha256(data.verifier), code_challenge_method: "S256" };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (c.env.OIDC_MFA_ACR) url.searchParams.set("acr_values", c.env.OIDC_MFA_ACR);
    c.header("Set-Cookie", `${cookie}=${encoded}; ${cookieOptions}; Max-Age=300`);
    return c.redirect(url.href);
  } catch { return c.redirect("/login?error=unavailable"); }
});

oidc.get("/callback", async c => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Set-Cookie", `${cookie}=; ${cookieOptions}; Max-Age=0`);
  const encoded = readCookie(c.req.raw, cookie);
  const code = c.req.query("code");
  if (!encoded || !code || await sha256(encoded) !== c.req.query("state")) return c.redirect("/login?error=expired");
  try {
    const data = flow.parse(JSON.parse(new TextDecoder().decode(base64url.decode(encoded))));
    if (Date.now() - data.started > 300000) return c.redirect("/login?error=expired");
    const p = await provider(c.env);
    const result = await fetch(p.token_endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ code, grant_type: "authorization_code", client_id: p.client, client_secret: p.secret, redirect_uri: p.redirect, code_verifier: data.verifier }) });
    if (!result.ok) throw new Error("Exchange failed");
    const { id_token } = z.object({ id_token: z.string() }).parse(await result.json());
    const { payload } = await jwtVerify(id_token, createRemoteJWKSet(new URL(p.jwks_uri)), {
      issuer: p.issuer, audience: p.client, algorithms: ["RS256", "ES256"], requiredClaims: ["exp", "iat"], maxTokenAge: "5m", clockTolerance: 10,
    });
    const claims = strongClaims(payload, p.client, data.nonce, c.env.OIDC_MFA_ACR);
    const email = normalEmail(claims.email);
    const db = c.env.DB;
    const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<string>("id");
    const linked = await db.prepare("SELECT user_id FROM oidc_links WHERE issuer = ? AND subject = ?").bind(p.issuer, claims.sub).first<string>("user_id");
    if (linked && linked !== existing) throw new Error("Identity mismatch");
    const user = existing ?? await createAccount(c.env, { email, verified: true, invite: data.invite });
    const token = randomToken();
    const sid = await sha256(token);
    const now = Date.now();
    const expires = now + 8 * 3600000;
    const [, session] = await db.batch([
      db.prepare("INSERT OR IGNORE INTO oidc_links(issuer, subject, user_id) VALUES (?,?,?)").bind(p.issuer, claims.sub, user),
      db.prepare(`INSERT INTO sessions(id,user_id,expires_at) SELECT ?, user_id, ? FROM oidc_links
        WHERE issuer=? AND subject=? AND user_id=? AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id=?)`)
        .bind(sid, expires, p.issuer, claims.sub, user, user),
      db.prepare("INSERT INTO strong_sessions SELECT ?,?,? WHERE changes()=1").bind(sid, strongProvider(c.env), claims.auth_time * 1000),
      db.prepare("INSERT INTO enterprise_events SELECT ?,?, 'oidc.login', NULL, ? WHERE changes()=1").bind(crypto.randomUUID(), user, now),
      db.prepare("UPDATE users SET email_verified_at=? WHERE id=? AND email=? AND email_verified_at IS NULL AND changes()=1")
        .bind(now, user, email),
    ]);
    if (!session.meta.changes) throw new Error("Identity not available");
    if (existing && data.invite) await acceptInvite(c.env, data.invite, user);
    c.header("Set-Cookie", sessionCookie(token, expires, true), { append: true });
    return c.redirect(safeNextPath(data.next));
  } catch {
    // Never log provider responses, tokens or profile claims.
    return c.redirect("/login?error=oidc");
  }
});
