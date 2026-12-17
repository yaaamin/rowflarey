// Rowflare Worker: control plane (accounts, workspaces, bases in D1), routing to one Durable Object per base,
// attachments in R2 or S3, public forms and the REST API. Static app assets are served by Workers Assets.
import { Hono } from "hono";
import { buildOpenApi, scalarHtml } from "./api-docs";
import { buildBaseOpenApi } from "./api-docs-schema";
import { baseAccess, HttpError, stubFor, workspaceMembers, type AppContext, type Vars } from "./access";
import { can, roles } from "../shared/permissions";
import { serviceAccounts, serviceAuth, serviceSecret } from "./modules/workspaces/serviceAccounts";
import { credentials, revokeSession } from "./modules/workspaces/credentials";
import { privacy } from "./modules/workspaces/privacy";
import type { Env } from "./env";
import { attachments, deleteBaseFiles, fileName, readAttachment } from "./attachments";
import { oidc } from "./oidc";
import { passkeyPrompt, passkeys } from "./passkeys";
import { authSettings, resolveAuth } from "./instance-auth";
import { storageSettings } from "./instance-storage";
import { enterprise } from "./modules/workspaces/enterprise";
import { authenticate, strongProvider, clearCookie, hashPassword, randomToken, sha256, verifyPassword, type User } from "./auth";
import { requireUser } from "./access";
import { requireWorkspace } from "./modules/workspaces/access";
import { listWorkspaces } from "./modules/workspaces/repository";
import { workspaceReads } from "./modules/workspaces/routes";
import { administration } from "./modules/workspaces/administration";
import { changeMember } from "./modules/workspaces/members";
import { acceptInvite, checkInvite, createAccount, createWorkspace, newId, normalEmail, sessionHeader, signInProvenEmail } from "./accounts";
import { adoptAdmin, claimInstance, instanceState, isInstanceAdmin, requireInstanceAdmin, saveSignupPolicy, setupConfigured } from "./instance";
import { TEMPLATES } from "./templates";
import type { RowOp, SchemaOp } from "./base-do";
import { bulkRequest } from "./base/jobs";
import type { Role } from "../shared/types";
import { formDefinition } from "../shared/forms";
import { COLORS, COMPUTED_TYPES } from "../shared/types";
import { newAttachmentId } from "../shared/ids";
import { apiV1 } from "./api-v1";
import { mcpRoutes } from "./mcp/server";
import { benchRoutes } from "./bench";
import { automationRoutes } from "./routes-automations";
import { aiRoutes } from "./routes-ai";
import { commentRoutes } from "./routes-comments";
import { expireNotifications, notificationRoutes } from "./notifications";
import { ensureSchema } from "./schema";
import { maintenance } from "./recovery/maintenance";
import { observeQuery, requestTelemetry } from "./telemetry";
import { devHostingRoutes, useDevHosting } from "./dev-hosting";
import { codeMail, instanceMailer, issueToken, resetMail, underMailLimit, useToken, verifyMail } from "./account-mail";
import { checkCode, emailAuthMode, issueCode } from "./email-code";
import { addUpload, recountStorage, storageUsed } from "./limits";
import { failure, hosting, hostingExempt, LimitError, planFor, setHosting, type Hosting, type LimitInfo } from "./hosting";

export { BaseDO } from "./base-do";


const app = new Hono<{ Bindings: Env; Variables: Vars }>();
app.use("*", requestTelemetry);

// Public documentation does not need a database or an authenticated session.
// Build on request so routes registered by hosting extensions are included too.
app.get("/openapi.json", c => c.json(buildOpenApi(app.routes)));
app.get("/scalar", c => c.html(scalarHtml));

const id = newId;
// Behind a TLS-terminating proxy (Docker + Caddy/nginx) the request arrives over http, so APP_URL decides too.
const isSecure = (c: AppContext) => new URL(c.req.url).protocol === "https:" || /^https:/i.test(c.env.APP_URL ?? "");

app.onError((err, c) => {
  if (err instanceof LimitError) return c.json({ error: err.message, limit: err.limit }, 402);
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  return c.json({ error: "Internal error" }, 500);
});

const SIGN_IN_PATHS = new Set(["/api/auth/login", "/api/auth/signup", "/api/auth/code", "/api/auth/code/verify", "/api/auth/passkeys/login/options", "/api/auth/passkeys/login/verify", "/api/setup", "/api/setup/adopt"]);

// Auth for every API call; cookie-authenticated writes must carry a custom header (CSRF guard).
app.use("/api/*", async (c, next) => {
  if (c.req.method === "GET" && (c.req.path === "/api/auth/me" || /^\/api\/workspaces(?:\/|$)/.test(c.req.path))) {
    c.header("Cache-Control", "private, no-store");
  }
  useDevHosting(c.env);
  await ensureSchema(c.env);
  if (/^\/api\/(config|auth|admin\/instance)(\/|$)/.test(c.req.path)) c.env = await resolveAuth(c.env);
  const secret = serviceSecret(c);
  if (secret && !c.req.path.startsWith("/api/v1/")) throw new HttpError(403, "Service accounts require REST v1");
  const auth = secret ? await serviceAuth(c.env, secret) : await authenticate(c.env, c.req.raw);
  c.set("service", !!secret);
  c.set("user", auth?.user ?? null);
  c.set("via", auth?.via ?? null);
  c.set("sessionId", auth?.sessionId);
  c.set("tokenId", auth?.tokenId);
  c.set("policy", auth?.policy);
  const m = c.req.method;
  // Only resource-authorized endpoints accept bearer credentials. Never use them for account changes.
  if (auth?.via === "token" && !/^\/api\/(?:v1|bases|files)\//.test(c.req.path) &&
      !(m === "GET" && /^\/api\/(?:auth\/me|workspaces(?:\/[^/]+\/bases)?)$/.test(c.req.path))) {
    throw new HttpError(403, "A browser session is required");
  }
  // Webhooks, public forms and read-only view links authenticate otherwise; a hosting may add more exempt prefixes.
  const exempt = c.req.path.startsWith("/api/forms/") || c.req.path.startsWith("/api/shared/") || c.req.path.startsWith("/api/hooks/") || hostingExempt(c.req.path);
  // Sign-in posts need it too, without a session: a form on another site must not sign a visitor into someone else's account.
  const signIn = m === "POST" && SIGN_IN_PATHS.has(c.req.path);
  const sessionWrite = auth?.via === "session" && m !== "GET" && m !== "HEAD" && (!exempt || c.req.path.startsWith("/api/admin/instance/"));
  if ((signIn || sessionWrite) && c.req.header("x-rf") !== "1") throw new HttpError(403, "Missing x-rf header");
  await next();
});


async function body<T>(c: AppContext): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: string; status?: number; limit?: LimitInfo }): T {
  if (!r.ok) throw failure(r, 400);
  return r.value;
}

// Personalized metadata must never be cached publicly, including authorization errors.
app.get("/api/bases/:base/openapi.json", async c => {
  c.header("Cache-Control", "private, no-store");
  const access = await baseAccess(c, c.req.param("base"), "read");
  const fieldKeys = c.req.query("fieldKeys") ?? "names";
  if (fieldKeys !== "names" && fieldKeys !== "ids") throw new HttpError(400, "fieldKeys must be names or ids");
  return c.json(buildBaseOpenApi(access.base, await access.stub.schema(), access.writable, fieldKeys));
});

// ---------- config ----------

app.get("/api/config", async c => {
  c.header("Cache-Control", "no-store");
  const state = await instanceState(c.env);
  return c.json({
    mode: c.env.MODE ?? "selfhost",
    setupRequired: state.setupRequired,
    setupConfigured: state.setupRequired && setupConfigured(c.env),
    signupOpen: !state.setupRequired && state.signupPolicy === "open",
    billing: !!hosting().billing,
    accountMail: !!instanceMailer(c.env),
    emailAuth: emailAuthMode(c.env),
    ...(c.env.instanceAuth?.code && c.env.instanceAuth.password ? { allowCode: true } : {}),
    ...(strongProvider(c.env) ? { oidc: true } : { passkeys: true }),
    signInOptions: [
      ...(strongProvider(c.env) ? [{ id: "oidc", label: "Sign in with OpenID Connect", url: "/api/auth/oidc/start" }] : []),
      ...(c.env.instanceAuth?.connectors ?? []).map(item => ({ id: `oidc-${item.id}`, label: `Sign in with ${item.label}`, url: `/api/auth/oidc/start?connector=${item.id}` })),
      ...(strongProvider(c.env) ? [] : hosting().signInOptions?.(c.env) ?? []),
    ],
    templates: TEMPLATES,
  });
});

// ---------- accounts ----------

const validEmail = (email: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);

app.post("/api/setup", async c => {
  c.header("Cache-Control", "no-store");
  const b = await body<Record<string, unknown> | null>(c);
  const name = String(b?.name ?? "").trim();
  const email = normalEmail(String(b?.email ?? ""));
  const workspaceName = String(b?.workspaceName ?? "").trim();
  const password = typeof b?.password === "string" ? b.password : "";
  const code = typeof b?.code === "string" ? b.code : "";
  if (!name || !workspaceName || name.length > 120 || workspaceName.length > 120) throw new HttpError(400, "Enter a name and workspace name (up to 120 characters each)");
  if (email.length > 254 || !validEmail(email)) throw new HttpError(400, "Enter a valid email");
  if (password.length < 8 || password.length > 1024) throw new HttpError(400, "Password must be 8 to 1024 characters");
  const { userId, workspaceId } = await claimInstance(c.env, { name, email, workspaceName, password, code });
  c.executionCtx.waitUntil(Promise.resolve().then(() => hosting().onWorkspaceCreated?.(c.env, workspaceId, userId))
    .catch(() => console.error("setup workspace notification failed")));
  if (!strongProvider(c.env)) c.header("Set-Cookie", await sessionHeader(c.env, userId, isSecure(c), "password"));
  return c.json({ workspaceId }, 201);
});

app.post("/api/setup/adopt", async c => {
  c.header("Cache-Control", "no-store");
  const b = await body<Record<string, unknown> | null>(c);
  const email = normalEmail(String(b?.email ?? ""));
  if (!validEmail(email)) throw new HttpError(400, "Enter the existing account's email");
  await adoptAdmin(c.env, email, typeof b?.code === "string" ? b.code : "");
  return c.json({ ok: true });
});

app.get("/api/admin/instance/settings", async c => {
  c.header("Cache-Control", "private, no-store");
  await requireInstanceAdmin(c);
  const { signupPolicy } = await instanceState(c.env);
  return c.json({ signupPolicy });
});

app.patch("/api/admin/instance/settings", async c => {
  c.header("Cache-Control", "private, no-store");
  const user = await requireInstanceAdmin(c);
  const signupPolicy = (await body<{ signupPolicy?: unknown } | null>(c))?.signupPolicy;
  if (signupPolicy !== "open" && signupPolicy !== "invite_only") throw new HttpError(400, "Choose open or invite_only");
  await saveSignupPolicy(c.env, user.id, signupPolicy);
  return c.json({ signupPolicy });
});

app.route("/api/admin/instance/authentication", authSettings);
app.route("/api/admin/instance/storage", storageSettings);
app.route("/api/admin/instance", administration);

function requireEmailAuth(c: AppContext, mode: "password" | "code") {
  const allowed = c.env.instanceAuth?.[mode] ?? (emailAuthMode(c.env) === mode);
  if (strongProvider(c.env) || !allowed) throw new HttpError(404, "Not found");
  if (mode === "code" && !instanceMailer(c.env)) throw new HttpError(503, "Account mail is unavailable");
}

app.post("/api/auth/code", async c => {
  requireEmailAuth(c, "code");
  const b = await body<{ email?: string }>(c);
  const email = normalEmail(String(b.email ?? ""));
  if (!validEmail(email)) throw new HttpError(400, "Enter a valid email");
  // The answer is the same for every address, known or not, and when the hourly limit is reached.
  const code = await issueCode(c.env, email, c.req.header("cf-connecting-ip") ?? null);
  if (code) c.executionCtx.waitUntil(instanceMailer(c.env)!(codeMail(email, code)).catch(() => console.error("code email failed")));
  return c.json({ ok: true });
});

app.post("/api/auth/code/verify", async c => {
  requireEmailAuth(c, "code");
  const b = await body<{ email?: string; code?: string; invite?: string }>(c);
  const email = normalEmail(String(b.email ?? ""));
  // A bad invite is refused before the code is used up.
  if (b.invite) await checkInvite(c.env, String(b.invite));
  if (!(await checkCode(c.env, email, String(b.code ?? "")))) throw new HttpError(400, "This code is wrong or has expired");
  const { userId } = await signInProvenEmail(c.env, { email, invite: b.invite ? String(b.invite) : undefined });
  c.header("Set-Cookie", await sessionHeader(c.env, userId, isSecure(c), "code"));
  return c.json({ ok: true });
});

app.post("/api/auth/signup", async c => {
  requireEmailAuth(c, "password");
  const b = await body<{ email: string; password: string; name?: string; invite?: string }>(c);
  const email = normalEmail(String(b.email ?? ""));
  if (!validEmail(email)) throw new HttpError(400, "Enter a valid email");
  const password = String(b.password ?? "");
  if (password.length < 8 || password.length > 1024) throw new HttpError(400, "Password must be 8 to 1024 characters");
  const userId = await createAccount(c.env, { email, name: String(b.name ?? ""), password, verified: false, invite: b.invite ? String(b.invite) : undefined });
  c.header("Set-Cookie", await sessionHeader(c.env, userId, isSecure(c), "password"));
  c.executionCtx.waitUntil(sendVerify(c, userId, email).catch(() => console.error("verification email failed")));
  return c.json({ ok: true });
});

const appOrigin = (c: AppContext) => (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, "");

/** Mails a verification link; false when this instance has no mail or the address had its emails for this hour. */
async function sendVerify(c: AppContext, userId: string, email: string): Promise<boolean> {
  const mailer = instanceMailer(c.env);
  if (!mailer || !(await underMailLimit(c.env, userId))) return false;
  const token = await issueToken(c.env, userId, "verify");
  await mailer(verifyMail(email, `${appOrigin(c)}/verify?token=${token}`));
  return true;
}

function requireMailer(c: AppContext) {
  const mailer = instanceMailer(c.env);
  if (!mailer) throw new HttpError(400, "Email is not set up on this instance");
  return mailer;
}

app.post("/api/auth/forgot", async c => {
  requireEmailAuth(c, "password");
  const mailer = requireMailer(c);
  const b = await body<{ email?: string }>(c);
  const email = String(b.email ?? "").trim().toLowerCase();
  const row = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
  // The answer is the same whether or not the address has an account.
  if (row && (await underMailLimit(c.env, row.id))) {
    const token = await issueToken(c.env, row.id, "reset");
    c.executionCtx.waitUntil(mailer(resetMail(email, `${appOrigin(c)}/reset?token=${token}`)).catch(() => console.error("reset email failed")));
  }
  return c.json({ ok: true });
});

app.post("/api/auth/reset", async c => {
  requireEmailAuth(c, "password");
  const b = await body<{ token?: string; password?: string }>(c);
  const password = String(b.password ?? "");
  if (password.length < 8) throw new HttpError(400, "Password must be at least 8 characters");
  const userId = await useToken(c.env, String(b.token ?? ""), "reset");
  if (!userId) throw new HttpError(400, "This link is invalid or has expired");
  const now = Date.now();
  await c.env.DB.prepare("UPDATE users SET password_hash = ?, email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?").bind(await hashPassword(password), now, userId).run();
  // Every other session of the account ends; the browser that reset the password stays or becomes signed in.
  const auth = await authenticate(c.env, c.req.raw);
  const keep = auth?.via === "session" && auth.user.id === userId ? auth.sessionId! : "";
  await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(userId, keep).run();
  if (!keep) {
    c.header("Set-Cookie", await sessionHeader(c.env, userId, isSecure(c), "password"));
  }
  return c.json({ ok: true });
});

app.post("/api/auth/verify", async c => {
  const b = await body<{ token?: string }>(c);
  const userId = await useToken(c.env, String(b.token ?? ""), "verify");
  if (!userId) throw new HttpError(400, "This link is invalid or has expired");
  await c.env.DB.prepare("UPDATE users SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?").bind(Date.now(), userId).run();
  return c.json({ ok: true });
});

app.post("/api/auth/verify/resend", async c => {
  requireEmailAuth(c, "password");
  const u = requireUser(c);
  requireMailer(c);
  if (await emailVerified(c.env, u.id)) return c.json({ ok: true });
  if (!(await sendVerify(c, u.id, u.email))) throw new HttpError(429, "Too many emails to this address; try again in an hour");
  return c.json({ ok: true });
});

async function emailVerified(env: Env, userId: string): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT email_verified_at FROM users WHERE id = ?").bind(userId).first<{ email_verified_at: number | null }>())?.email_verified_at;
}

app.post("/api/auth/login", async c => {
  requireEmailAuth(c, "password");
  const b = await body<{ email: string; password: string; invite?: string }>(c);
  const row = await c.env.DB.prepare("SELECT id, password_hash FROM users WHERE email = ?").bind(String(b.email ?? "").trim().toLowerCase()).first<{ id: string; password_hash: string }>();
  if (!row || !(await verifyPassword(String(b.password ?? ""), row.password_hash))) throw new HttpError(401, "Wrong email or password");
  if (await c.env.DB.prepare("SELECT 1 FROM suspended_accounts WHERE user_id = ?").bind(row.id).first()) throw new HttpError(403, "Account suspended");
  if (b.invite) await acceptInvite(c.env, b.invite, row.id);
  c.header("Set-Cookie", await sessionHeader(c.env, row.id, isSecure(c), "password"));
  return c.json({ ok: true });
});

app.post("/api/auth/logout", async c => {
  const auth = await authenticate(c.env, c.req.raw);
  if (auth?.sessionId) await revokeSession(c.env, auth.user.id, auth.sessionId);
  c.header("Set-Cookie", clearCookie(isSecure(c)));
  return c.json({ ok: true });
});

app.get("/api/auth/me", async c => {
  const u = c.get("user");
  if (!u) return c.json({ user: null, workspaces: [] });
  return c.json({
    user: { ...u, emailVerified: await emailVerified(c.env, u.id), instanceAdmin: c.get("via") === "session" && await isInstanceAdmin(c.env, u.id),
      passkeyPrompt: c.get("via") === "session" && await passkeyPrompt(c.env, c.get("sessionId")) },
    workspaces: await listWorkspaces(c.env, u.id, c.get("sessionId"), c.get("policy")),
  });
});

app.patch("/api/auth/me", async c => {
  const u = requireUser(c);
  const b = await body<{ name?: string; password?: string; currentPassword?: string }>(c);
  if (b.name !== undefined) await c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(String(b.name).trim() || u.name, u.id).run();
  if (b.password !== undefined) {
    requireEmailAuth(c, "password");
    const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(u.id).first<{ password_hash: string }>();
    if (!(await verifyPassword(String(b.currentPassword ?? ""), row?.password_hash ?? null))) throw new HttpError(400, "Current password is wrong");
    if (String(b.password).length < 8) throw new HttpError(400, "Password must be at least 8 characters");
    await c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(b.password), u.id).run();
  }
  return c.json({ ok: true });
});

// ---------- workspaces & members ----------

app.route("/api", workspaceReads);

app.post("/api/workspaces", async c => {
  const u = requireUser(c);
  const b = await body<{ name: string }>(c);
  return c.json({ id: await createWorkspace(c.env, u.id, String(b.name ?? "").trim() || "Workspace") });
});

app.patch("/api/workspaces/:ws", async c => {
  await requireWorkspace(c, c.req.param("ws"), "owner");
  const b = await body<{ name: string }>(c);
  await c.env.DB.prepare("UPDATE workspaces SET name = ? WHERE id = ?").bind(String(b.name ?? "").trim() || "Workspace", c.req.param("ws")).run();
  return c.json({ ok: true });
});

app.delete("/api/workspaces/:ws", async c => {
  const wsId = c.req.param("ws");
  await requireWorkspace(c, wsId, "owner");
  await hosting().beforeWorkspaceDeleted?.(c.env, wsId);
  const { results } = await c.env.DB.prepare("SELECT id FROM bases WHERE workspace_id = ?").bind(wsId).all<{ id: string }>();
  for (const b of results) await destroyBase(c.env, b.id);
  await c.env.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(wsId).run();
  return c.json({ ok: true });
});

app.patch("/api/workspaces/:ws/members/:user", async c => {
  const wsId = c.req.param("ws");
  const actor = await requireWorkspace(c, wsId, "members");
  const b = await body<{ role: Role }>(c);
  if (!roles.includes(b.role)) throw new HttpError(400, "Invalid role");
  if (actor.role !== "owner" && can(b.role, "members")) throw new HttpError(403, "Only owners can assign this role");
  await changeMember(c, wsId, c.req.param("user"), b.role, actor.role);
  return c.json({ ok: true });
});

app.delete("/api/workspaces/:ws/members/:user", async c => {
  const wsId = c.req.param("ws");
  const { user, role } = await requireWorkspace(c, wsId, user0(c) === c.req.param("user") ? "viewer" : "members");
  await changeMember(c, wsId, c.req.param("user"), null, role);
  return c.json({ ok: true, self: user.id === c.req.param("user") });
});

function user0(c: AppContext) {
  return c.get("user")?.id;
}

app.post("/api/workspaces/:ws/invites", async c => {
  const wsId = c.req.param("ws");
  const { user, role: caller } = await requireWorkspace(c, wsId, "members");
  const b = await body<{ role?: Role }>(c);
  const role = b.role ?? "editor";
  if (!roles.includes(role)) throw new HttpError(400, "Invalid role");
  if (caller !== "owner" && can(role, "members")) throw new HttpError(403, "Only owners can invite this role");
  const inviteId = randomToken(18);
  await c.env.DB.prepare("INSERT INTO invites (id, workspace_id, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(inviteId, wsId, role, user.id, Date.now(), Date.now() + 7 * 86400000)
    .run();
  return c.json({ id: inviteId, url: `${new URL(c.req.url).origin}/invite/${inviteId}` });
});

app.get("/api/invites/:id", async c => {
  const inv = await c.env.DB.prepare("SELECT i.role, i.expires_at, i.workspace_id, w.name FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE i.id = ?")
    .bind(c.req.param("id"))
    .first<{ role: Role; expires_at: number; workspace_id: string; name: string }>();
  if (!inv || inv.expires_at < Date.now()) throw new HttpError(404, "This invite link is invalid or expired");
  return c.json({ workspace: inv.name, workspaceId: inv.workspace_id, role: inv.role });
});

app.post("/api/invites/:id/accept", async c => {
  const u = requireUser(c);
  return c.json({ workspaceId: await acceptInvite(c.env, c.req.param("id"), u.id) });
});

// ---------- bases ----------

async function createBase(env: Env, wsId: string, name: string, template: string, user: User): Promise<string> {
  const baseId = id("app");
  const color = COLORS[Math.floor(Math.random() * COLORS.length)];
  await env.DB.prepare("INSERT INTO bases (id, workspace_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)").bind(baseId, wsId, name, color, Date.now()).run();
  await stubFor(env, baseId).init(baseId, { template, members: await workspaceMembers(env, wsId), actor: { userId: user.id, name: user.name } });
  return baseId;
}

async function destroyBase(env: Env, baseId: string) {
  const files = attachments(env);
  await stubFor(env, baseId).destroy();
  await deleteBaseFiles(files, baseId);
  await env.DB.prepare("DELETE FROM bases WHERE id = ?").bind(baseId).run();
}

/** Refuses a new base when the workspace's plan has no room for it. */
async function checkBaseLimit(env: Env, wsId: string) {
  const plan = await planFor(env, wsId);
  const max = plan.limits.bases;
  if (max === undefined) return;
  const n = (await env.DB.prepare("SELECT count(*) n FROM bases WHERE workspace_id = ?").bind(wsId).first<{ n: number }>())?.n ?? 0;
  if (n >= max) throw new LimitError(`This plan allows ${max.toLocaleString("en-US")} ${max === 1 ? "base" : "bases"} per workspace`, { key: "bases", limit: max, upgradeUrl: plan.upgradeUrl });
}

app.post("/api/workspaces/:ws/bases", async c => {
  const wsId = c.req.param("ws");
  const { user } = await requireWorkspace(c, wsId, "createBase");
  await checkBaseLimit(c.env, wsId);
  const b = await body<{ name?: string; template?: string }>(c);
  const template = TEMPLATES.some(t => t.slug === b.template) ? b.template! : "blank";
  const name = String(b.name ?? "").trim() || TEMPLATES.find(t => t.slug === template)?.name || "Untitled base";
  return c.json({ id: await createBase(c.env, wsId, name, template, user) });
});

app.get("/api/bases/:base", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const members = await workspaceMembers(c.env, a.base.workspace_id);
  await a.stub.setMembers(members);
  return c.json({ base: a.base, role: a.role, writable: a.writable, restricted: a.restricted, schema: await a.stub.schema(), members, me: a.user });
});

app.patch("/api/bases/:base", async c => {
  const a = await baseAccess(c, c.req.param("base"), "schema");
  const b = await body<{ name?: string; color?: string }>(c);
  await c.env.DB.prepare("UPDATE bases SET name = coalesce(?, name), color = coalesce(?, color) WHERE id = ?").bind(b.name?.trim() || null, b.color ?? null, a.base.id).run();
  return c.json({ ok: true });
});

app.delete("/api/bases/:base", async c => {
  const a = await baseAccess(c, c.req.param("base"), "admin");
  await destroyBase(c.env, a.base.id);
  return c.json({ ok: true });
});

app.post("/api/bases/:base/rows/check", async c => {
  const a = await baseAccess(c, c.req.param("base"), "write");
  const b = await body<{ count?: number }>(c);
  unwrap(await a.stub.checkRoom(Number(b.count) || 0));
  return c.json({ ok: true });
});

app.post("/api/bases/:base/query", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const b = await body<{ tableId: string } & import("./base/store").QueryInput>(c);
  const authority = JSON.stringify([a.user.id, a.role, a.restricted, c.get("tokenId"), c.get("policy")]);
  return c.json(await observeQuery(c, "window", async () => unwrap(await a.stub.query(b.tableId, b, authority))));
});

app.post("/api/bases/:base/aggregate", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const b = await body<{ tableId: string } & import("./base/aggregate").AggregateInput>(c);
  return c.json(unwrap(await a.stub.aggregate(b.tableId, b)));
});

app.post("/api/bases/:base/aggregate/records", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const b = await body<{ tableId: string; key: import("./base/aggregate").GroupKey[] } & import("./base/aggregate").AggregateInput>(c);
  return c.json(unwrap(await a.stub.aggregateRecords(b.tableId, b, b.key)));
});


app.post("/api/bases/:base/rows/get", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const b = await body<{ tableId: string; ids: number[] }>(c);
  if (!Array.isArray(b.ids) || b.ids.length > 2000) throw new HttpError(400, "Pass up to 2,000 ids");
  return c.json(unwrap(await a.stub.rows(b.tableId, b.ids)));
});

app.post("/api/bases/:base/paths/explain", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const b = await body<{ fieldId: string; rowId: number; targetId: number }>(c);
  return c.json({ path: unwrap(await a.stub.explainPath(String(b.fieldId), Number(b.rowId), Number(b.targetId))) });
});

app.post("/api/bases/:base/jobs/bulk", async c => {
  const a = await baseAccess(c, c.req.param("base"), "write");
  const session = c.get("sessionId");
  if (!session || c.get("via") !== "session") throw new HttpError(403, "Bulk updates require a browser session");
  const request = bulkRequest.safeParse(await body<unknown>(c));
  if (!request.success || JSON.stringify(request.data).length > 65536) throw new HttpError(400, "Invalid bulk update");
  const job = unwrap(await a.stub.submitBulk(a.actor, session, request.data));
  if (!job) throw new HttpError(409, "Request ID already used for a different selection or update");
  return c.json(job, 202);
});

app.get("/api/bases/:base/jobs/bulk/:id", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const job = await a.stub.bulkStatus(a.user.id, Number(c.req.param("id")));
  if (!job) throw new HttpError(404, "Job not found");
  c.header("Cache-Control", "no-store");
  return c.json(job);
});

app.post("/api/bases/:base/jobs/bulk/:id/cancel", async c => {
  const a = await baseAccess(c, c.req.param("base"), "write");
  const job = await a.stub.cancelBulk(a.user.id, Number(c.req.param("id")));
  if (!job) throw new HttpError(404, "Job not found");
  return c.json(job);
});

app.post("/api/bases/:base/jobs/:id/retry", async c => {
  const a = await baseAccess(c, c.req.param("base"), "schema");
  await a.stub.retryMaintenance(Number(c.req.param("id")));
  return c.json({ ok: true });
});

app.post("/api/bases/:base/rows", async c => {
  const a = await baseAccess(c, c.req.param("base"), "write");
  const b = await body<RowOp & { clientId?: string }>(c);
  const result = await a.stub.rowOp(a.actor, b, b.clientId);
  if (!result.ok && result.conflict) {
    const requestId = c.get("requestId");
    return c.json({ error: { code: "record_conflict", message: result.error, details: result.conflict, requestId } }, 409);
  }
  return c.json(unwrap(result));
});

app.post("/api/bases/:base/schema", async c => {
  const a = await baseAccess(c, c.req.param("base"), "schema");
  const b = await body<SchemaOp & { clientId?: string }>(c);
  const res = unwrap(await a.stub.schemaOp(a.actor, b, b.clientId));
  return c.json({ schema: res.schema, id: res.id });
});

app.get("/api/bases/:base/ws", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  if (c.req.header("Upgrade") !== "websocket") throw new HttpError(426, "Expected WebSocket");
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-user-id", a.user.id);
  headers.set("x-user-name", encodeURIComponent(a.user.name));
  headers.set("x-auth-kind", c.get("via")!);
  headers.set("x-auth-id", c.get("sessionId") ?? c.get("tokenId") ?? "");
  return a.stub.fetch(new Request(c.req.url, { headers }));
});

app.get("/api/bases/:base/export.csv", async c => {
  const a = await baseAccess(c, c.req.param("base"), "read");
  const tableId = c.req.query("tableId") ?? "";
  const csv = unwrap(await a.stub.exportCsv(tableId, c.req.query("viewId") || undefined));
  const name = (c.req.query("name") ?? "export").replace(/[^\w\- ]+/g, "_");
  return new Response("﻿" + csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
});

app.post("/api/bases/:base/import/airtable", async c => {
  const a = await baseAccess(c, c.req.param("base"), "schema");
  const b = await body<{ token: string; airtableBaseId: string }>(c);
  return c.json(unwrap(await a.stub.startAirtableImport(a.actor, b, {
    workspace: a.base.workspace_id, kind: c.get("via")!, credential: c.get("sessionId") ?? c.get("tokenId")!,
  })));
});

// ---------- attachments ----------

const MAX_UPLOAD = 100 * 1024 * 1024;

async function storeUpload(c: AppContext, baseId: string, workspaceId: string, opts: { form?: boolean } = {}) {
  const name = (c.req.query("name") ?? "file").slice(0, 200);
  const type = c.req.header("Content-Type") ?? "application/octet-stream";
  const size = Number(c.req.header("Content-Length") ?? "0");
  if (size > MAX_UPLOAD) throw new HttpError(413, "Files are limited to 100 MB");
  if (!c.req.raw.body) throw new HttpError(400, "Empty upload");
  const plan = await planFor(c.env, workspaceId);
  const max = plan.limits.attachmentBytes;
  const used = max === undefined ? 0 : await storageUsed(c.env, workspaceId);
  const over = (n: number) =>
    new LimitError(`This plan allows ${fmtBytes(max!)} of attachments; ${fmtBytes(Math.max(0, max! - used))} ${max! - used === 1 ? "is" : "are"} left`, { key: "attachments", limit: max!, upgradeUrl: plan.upgradeUrl });
  if (max !== undefined && used + size > max) throw over(size);
  const attId = newAttachmentId();
  // Form uploads live under a distinct prefix so submissions cannot reference arbitrary files.
  const key = `${baseId}/${opts.form ? "form-" : ""}${attId}/${fileName(name)}`;
  const files = attachments(c.env);
  const stored = await files.put(key, c.req.raw.body, type);
  // Without a Content-Length the size is known only now.
  if (stored > MAX_UPLOAD || (max !== undefined && used + stored > max)) {
    await files.delete([key]);
    if (stored > MAX_UPLOAD) throw new HttpError(413, "Files are limited to 100 MB");
    throw over(stored);
  }
  await addUpload(c.env, workspaceId, stored);
  await stubFor(c.env, baseId).noteFile(key, stored);
  return { id: attId, name, size: stored, type, key };
}

/** Bytes as people read them, in the same decimal units as the app: "1,000 bytes" below 10 KB, else "500 KB", "100 MB", "20 GB". */
function fmtBytes(n: number): string {
  const units: [number, string][] = [[1e9, "GB"], [1e6, "MB"], [1e3, "KB"]];
  for (const [u, label] of units) if (n >= u * 10 || (n >= u && u > 1e3)) return `${(n / u).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${label}`;
  return `${n.toLocaleString("en-US")} bytes`;
}

app.post("/api/bases/:base/attachments", async c => {
  const a = await baseAccess(c, c.req.param("base"), "write");
  return c.json(await storeUpload(c, a.base.id, a.base.workspace_id));
});

app.get("/api/files/*", async c => {
  const key = decodeURIComponent(c.req.path.slice("/api/files/".length));
  const baseId = key.split("/")[0];
  // Private attachments use the same membership, base and token checks as records.
  await baseAccess(c, baseId, "read");
  return serveFile(c, key);
});

async function serveFile(c: AppContext, key: string): Promise<Response> {
  const response = await readAttachment(attachments(c.env), key, c.req.raw.headers);
  if (!response) throw new HttpError(404, "File not found");
  return response;
}

// ---------- public forms ----------

app.post("/api/bases/:base/forms", async c => {
  const a = await baseAccess(c, c.req.param("base"), "share");
  const b = await body<{ viewId: string }>(c);
  const schema = await a.stub.schema();
  const view = schema.views.find(v => v.id === b.viewId && v.type === "form");
  if (!view) throw new HttpError(404, "Form view not found");
  let shareId = view.config.form?.shareId;
  if (!shareId) {
    shareId = randomToken(16);
    await c.env.DB.prepare("INSERT INTO shares (id, base_id, table_id, view_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(shareId, a.base.id, view.tableId, view.id, Date.now()).run();
    unwrap(await a.stub.schemaOp(a.actor, { op: "updateView", viewId: view.id, patch: { config: { form: { ...view.config.form, shareId } } } }));
  }
  return c.json({ shareId, url: `${new URL(c.req.url).origin}/form/${shareId}` });
});

app.delete("/api/bases/:base/forms/:share", async c => {
  const a = await baseAccess(c, c.req.param("base"), "schema");
  const share = await c.env.DB.prepare("SELECT view_id FROM shares WHERE id = ? AND base_id = ?").bind(c.req.param("share"), a.base.id).first<{ view_id: string }>();
  if (!share) throw new HttpError(404, "Not found");
  await c.env.DB.prepare("DELETE FROM shares WHERE id = ?").bind(c.req.param("share")).run();
  const schema = await a.stub.schema();
  const view = schema.views.find(v => v.id === share.view_id);
  if (view) unwrap(await a.stub.schemaOp(a.actor, { op: "updateView", viewId: view.id, patch: { config: { form: { ...view.config.form, shareId: undefined } } } }));
  return c.json({ ok: true });
});

async function loadShare(env: Env, shareId: string) {
  const share = await env.DB.prepare("SELECT s.base_id, s.table_id, s.view_id, b.workspace_id FROM shares s JOIN bases b ON b.id = s.base_id WHERE s.id = ? AND NOT EXISTS (SELECT 1 FROM private_bases WHERE base_id = b.id)")
    .bind(shareId)
    .first<{ base_id: string; table_id: string; view_id: string; workspace_id: string }>();
  if (!share) throw new HttpError(404, "This form is no longer available");
  const stub = stubFor(env, share.base_id);
  const schema = await stub.schema();
  const view = schema.views.find(v => v.id === share.view_id);
  if (!view || view.type !== "form") throw new HttpError(404, "This form is no longer available");
  const fields = (view.config.form?.fields ?? [])
    .filter(ff => ff.kind !== "text")
    .map(ff => ({ ff, f: schema.fields.find(x => x.id === ff.fieldId && x.tableId === share.table_id) }))
    .filter((x): x is { ff: typeof x.ff; f: NonNullable<typeof x.f> } => !!x.f && !COMPUTED_TYPES.has(x.f.type));
  return { share, stub, schema, view, fields };
}

app.get("/api/forms/:share", async c => {
  const { view, fields, schema, share } = await loadShare(c.env, c.req.param("share"));
  const linkOptions: Record<string, { id: number; t: string }[]> = {};
  const stub = stubFor(c.env, share.base_id);
  for (const { f } of fields) {
    if (f.type !== "link" || !f.options.linkedTableId) continue;
    const q = unwrap(await stub.query(f.options.linkedTableId, { limit: 500 }));
    const primary = schema.tables.find(t => t.id === f.options.linkedTableId)?.primaryFieldId ?? "";
    linkOptions[f.id] = q.rows.map(r => ({ id: r.id, t: String(r.cells[primary] ?? "") }));
  }
  return c.json({
    ...formDefinition(view, fields),
    linkOptions,
  });
});

// The form page preloads the first records of each linked table; typing in the picker searches the rest here.
app.get("/api/forms/:share/links/:field", async c => {
  const { fields, schema, stub } = await loadShare(c.env, c.req.param("share"));
  const f = fields.find(x => x.f.id === c.req.param("field") && x.f.type === "link")?.f;
  if (!f?.options.linkedTableId) throw new HttpError(404, "Not found");
  const primary = schema.tables.find(t => t.id === f.options.linkedTableId)?.primaryFieldId ?? "";
  const search = (c.req.query("q") ?? "").slice(0, 200);
  const q = unwrap(await stub.query(f.options.linkedTableId, { search, searchFieldIds: [primary], limit: 50 }));
  return c.json(q.rows.map(r => ({ id: r.id, t: String(r.cells[primary] ?? "") })));
});

app.post("/api/forms/:share", async c => {
  const { share, stub, fields } = await loadShare(c.env, c.req.param("share"));
  const b = await body<{ cells: Record<string, unknown> }>(c);
  const cells: Record<string, unknown> = {};
  for (const { ff, f } of fields) {
    const v = b.cells?.[f.id];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    if (ff.required && empty) throw new HttpError(400, `${ff.label || f.name} is required`);
    if (f.type === "attachment" && Array.isArray(v)) {
      // Only accept files uploaded through this form's upload endpoint.
      cells[f.id] = v.filter(x => typeof x?.key === "string" && x.key.startsWith(`${share.base_id}/form-`));
    } else if (!empty) cells[f.id] = v;
  }
  unwrap(await stub.rowOp({ userId: "", name: "Form" }, { op: "create", tableId: share.table_id, rows: [{ cells }], typecast: false }));
  return c.json({ ok: true });
});

app.post("/api/forms/:share/attachments", async c => {
  const { share } = await loadShare(c.env, c.req.param("share"));
  return c.json(await storeUpload(c, share.base_id, share.workspace_id, { form: true }));
});

// ---------- read-only view links ----------
// A share of a form view accepts submissions; a share of any other view is a read-only link to it.

const viewShareUrl = (c: AppContext, shareId: string) => `${appOrigin(c)}/share/${shareId}`;

async function sharableView(c: AppContext, need: "read" | "share" | "schema") {
  const a = await baseAccess(c, c.req.param("base")!, need);
  const view = (await a.stub.schema()).views.find(v => v.id === c.req.param("view"));
  if (!view || view.type === "form") throw new HttpError(404, "View not found");
  const row = await c.env.DB.prepare("SELECT id FROM shares WHERE base_id = ? AND view_id = ?").bind(a.base.id, view.id).first<{ id: string }>();
  return { a, view, shareId: row?.id ?? null };
}

app.get("/api/bases/:base/views/:view/share", async c => {
  const { shareId } = await sharableView(c, "read");
  return c.json({ shareId, url: shareId ? viewShareUrl(c, shareId) : null });
});

app.post("/api/bases/:base/views/:view/share", async c => {
  const { a, view, shareId: existing } = await sharableView(c, "share");
  let shareId = existing;
  if (!shareId) {
    shareId = randomToken(16);
    await c.env.DB.prepare("INSERT INTO shares (id, base_id, table_id, view_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(shareId, a.base.id, view.tableId, view.id, Date.now()).run();
  }
  return c.json({ shareId, url: viewShareUrl(c, shareId) });
});

app.delete("/api/bases/:base/views/:view/share", async c => {
  const { a, view } = await sharableView(c, "schema");
  await c.env.DB.prepare("DELETE FROM shares WHERE base_id = ? AND view_id = ?").bind(a.base.id, view.id).run();
  return c.json({ ok: true });
});

async function loadViewShare(env: Env, shareId: string) {
  const share = await env.DB.prepare("SELECT base_id, view_id FROM shares WHERE id = ? AND NOT EXISTS (SELECT 1 FROM private_bases WHERE base_id = shares.base_id)").bind(shareId).first<{ base_id: string; view_id: string }>();
  const gone = new HttpError(404, "This link is no longer available");
  if (!share) throw gone;
  const stub = stubFor(env, share.base_id);
  const view = (await stub.schema()).views.find(v => v.id === share.view_id);
  if (!view || view.type === "form") throw gone;
  return { share, stub, view };
}

app.get("/api/shared/:share", async c => {
  const { stub, view } = await loadViewShare(c.env, c.req.param("share"));
  const search = (c.req.query("q") ?? "").slice(0, 200);
  const offset = Number(c.req.query("offset") ?? 0) || 0;
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
  return c.json(unwrap(await stub.sharedPage(view.id, { search, offset, limit: 100 })));
});

app.get("/api/shared/:share/files/:row/*", async c => {
  const { share, stub, view } = await loadViewShare(c.env, c.req.param("share"));
  const prefix = `/api/shared/${c.req.param("share")}/files/${c.req.param("row")}/`;
  const key = decodeURIComponent(c.req.path.slice(prefix.length));
  const rowId = Number(c.req.param("row"));
  if (!key.startsWith(`${share.base_id}/`) || !Number.isInteger(rowId) || !unwrap(await stub.sharedFile(view.id, rowId, key))) throw new HttpError(404, "File not found");
  return serveFile(c, key);
});

app.route("/api/auth/oidc", oidc);
app.route("/api/auth/passkeys", passkeys);
app.route("/api", enterprise);
app.route("/api", credentials);
app.route("/api", serviceAccounts);
app.route("/api", privacy);

app.route("/api", aiRoutes);
app.route("/api", commentRoutes);
app.route("/api", notificationRoutes);
app.route("/api", automationRoutes);
app.route("/api/v1", apiV1);
app.route("/api/_bench", benchRoutes);
app.route("/mcp", mcpRoutes);

// A not-found handler, not a catch-all route, so routes a hosting adds later still match.
app.notFound(c => (c.req.path.startsWith("/api/") ? c.json({ error: "Not found" }, 404) : c.text("Not found", 404)));

/** Registers a hosting extension and its routes; a hosted edition calls this once at module load. */
devHostingRoutes(app);

export function extendApp(h: Hosting) {
  setHosting(h);
  h.routes?.(app);
}

// ---------- scheduled cleanup ----------

async function cleanup(env: Env) {
  await ensureSchema(env);
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
  await env.DB.prepare("DELETE FROM workspace_grants WHERE expires_at <= ?").bind(Date.now()).run();
  await env.DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(Date.now()).run();
  await expireNotifications(env);
  await recountStorage(env, Date.now());
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (request.method === "GET" && new URL(request.url).pathname === "/api/live") return new Response(null, { status: 204 });
    if (env.RECOVERY_MODE) return maintenance(request, env);
    return app.fetch(request, env, ctx);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (env.RECOVERY_MODE) return;
    await ensureSchema(env);
    ctx.waitUntil(cleanup(env));
    const extra = hosting().scheduled;
    if (extra) ctx.waitUntil(extra(env, Date.now()));
  },
} satisfies ExportedHandler<Env>;

export { cleanup, createBase };
