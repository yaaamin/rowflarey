import { Hono } from "hono";
import { z } from "zod";
import { HttpError, workspaceMembers, type AppContext, type Vars } from "../../access";
import { newId, syncMembers } from "../../accounts";
import { freshPasskeyProof, strongProvider, verifyPassword } from "../../auth";
import { checkCode, emailAuthMode } from "../../email-code";
import type { Env } from "../../env";
import { requireInstanceAdmin } from "../../instance";

export const administration = new Hono<{ Bindings: Env; Variables: Vars }>();

administration.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await requireInstanceAdmin(c);
  await next();
});

const proof = z.object({ reason: z.string().trim().min(1).max(500), credential: z.string().min(1).max(1024) });
const grant = proof.extend({ role: z.enum(["owner", "editor", "viewer"]), duration: z.enum(["hour", "day", "permanent"]) });
const suspension = proof.extend({ suspended: z.boolean() });

async function verified<T extends { reason: string; credential: string }>(c: AppContext, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "Provide a reason, valid action and fresh authentication");
  const actor = c.get("user")!;
  const credential = parsed.data.credential;
  if (strongProvider(c.env)) {
    const session = c.get("sessionId")!;
    const recent = await c.env.DB.prepare("SELECT 1 FROM strong_sessions WHERE session_id=? AND verified_at>?").bind(session, Date.now() - 300000).first();
    if (!recent) throw new HttpError(403, "Sign in again with OpenID Connect before this action");
    return { actor: actor.id, session, data: parsed.data };
  }
  const valid = credential === "passkey" ? await freshPasskeyProof(c.env, c.get("sessionId"))
    : emailAuthMode(c.env) === "code"
    ? await checkCode(c.env, actor.email, credential)
    : await verifyPassword(credential, await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(actor.id).first<string>("password_hash"));
  if (!valid) throw new HttpError(403, "Authentication failed. Check your password, request a fresh code or confirm your passkey again.");
  return { actor: actor.id, session: c.get("sessionId")!, data: parsed.data };
}

// Check authority again inside the write transaction, after the password or code check.
const liveAdmin = `EXISTS (SELECT 1 FROM sessions s JOIN instance_admins a ON a.user_id = s.user_id
  WHERE s.id = ? AND s.user_id = ? AND s.expires_at > unixepoch('subsec') * 1000
  AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id = s.user_id))`;

administration.get("/directory", async c => {
  const [workspaces, users, audit] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT w.id, w.name, w.created_at, m.role, g.role temporary_role, g.expires_at
      FROM workspaces w LEFT JOIN members m ON m.workspace_id = w.id AND m.user_id = ?
      LEFT JOIN live_workspace_grants g ON g.workspace_id = w.id AND g.session_id = ?
      ORDER BY w.name COLLATE NOCASE, w.id`).bind(c.get("user")!.id, c.get("sessionId")!),
    c.env.DB.prepare(`SELECT u.id, u.name, u.email, x.suspended_at, a.granted_at admin_since
      FROM users u LEFT JOIN suspended_accounts x ON x.user_id = u.id
      LEFT JOIN instance_admins a ON a.user_id = u.id ORDER BY u.name COLLATE NOCASE, u.id`),
    c.env.DB.prepare("SELECT * FROM instance_access_audit ORDER BY changed_at DESC, rowid DESC LIMIT 100"),
  ]);
  return c.json({ workspaces: workspaces.results, users: users.results, audit: audit.results });
});

administration.get("/directory/:ws/members", async c => {
  return c.json(await workspaceMembers(c.env, c.req.param("ws")));
});

administration.post("/directory/:ws/grant", async c => {
  const { actor, session, data } = await verified(c, grant);
  const ws = c.req.param("ws");
  const db = c.env.DB;
  const id = newId("aud");
  const now = Date.now();
  const expires = data.duration === "permanent" ? null : now + (data.duration === "hour" ? 3600000 : 86400000);
  // Audit insertion is the gate. Never demote an existing member or replace a live grant.
  const audit = db.prepare(`INSERT INTO instance_access_audit
    (id, actor_id, target_id, workspace_id, action, prior_role, new_role, reason, changed_at, expires_at)
    SELECT ?, ?, ?, w.id, 'grant', m.role, ?, ?, ?, ? FROM workspaces w
    LEFT JOIN members m ON m.workspace_id = w.id AND m.user_id = ?
    WHERE w.id = ? AND ${liveAdmin}
    AND (m.role IS NULL OR (m.role = 'viewer' AND ? IN ('editor','owner')) OR (m.role IN ('editor','creator','admin') AND ? = 'owner'))
    AND NOT EXISTS (SELECT 1 FROM live_workspace_grants WHERE session_id = ? AND workspace_id = w.id)`)
    .bind(id, actor, actor, data.role, data.reason, now, expires, actor, ws, session, actor, data.role, data.role, session);
  const write = expires === null
    ? db.prepare(`INSERT INTO members (workspace_id, user_id, role, created_at) SELECT ?, ?, ?, ? WHERE changes() = 1
        ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role`).bind(ws, actor, data.role, now)
    : db.prepare(`INSERT INTO workspace_grants (session_id, workspace_id, audit_id, role, expires_at)
        SELECT ?, ?, ?, ?, ? WHERE changes() = 1 ON CONFLICT(session_id, workspace_id)
        DO UPDATE SET audit_id = excluded.audit_id, role = excluded.role, expires_at = excluded.expires_at`)
        .bind(session, ws, id, data.role, expires);
  const statements = [audit, write];
  if (expires === null) statements.push(db.prepare(`DELETE FROM workspace_grants WHERE workspace_id = ?
    AND session_id IN (SELECT id FROM sessions WHERE user_id = ?) AND changes() = 1`).bind(ws, actor));
  const [, result] = await db.batch(statements);
  if (!result.meta.changes) throw new HttpError(409, "Choose a higher role or end the current temporary grant first");
  await refresh(c.env, ws, actor);
  return c.json({ role: data.role, expiresAt: expires });
});

administration.post("/directory/:ws/end", async c => {
  const { actor, session, data } = await verified(c, proof);
  const ws = c.req.param("ws");
  const db = c.env.DB;
  const [, result] = await db.batch([
    db.prepare(`INSERT INTO instance_access_audit (id, actor_id, target_id, workspace_id, action, prior_role, new_role, reason, changed_at)
      SELECT ?, ?, ?, g.workspace_id, 'end', g.role, m.role, ?, ? FROM live_workspace_grants g
      LEFT JOIN members m ON m.workspace_id = g.workspace_id AND m.user_id = g.user_id
      WHERE g.session_id = ? AND g.workspace_id = ? AND ${liveAdmin}`)
      .bind(newId("aud"), actor, actor, data.reason, Date.now(), session, ws, session, actor),
    db.prepare("DELETE FROM workspace_grants WHERE session_id = ? AND workspace_id = ? AND changes() = 1").bind(session, ws),
  ]);
  if (!result.meta.changes) throw new HttpError(409, "This temporary grant has ended");
  await refresh(c.env, ws, actor);
  return c.json({ ok: true });
});

administration.post("/users/:user/suspension", async c => {
  const { actor, session, data } = await verified(c, suspension);
  const user = c.req.param("user");
  if (actor === user) throw new HttpError(400, "You cannot suspend your own account");
  const db = c.env.DB;
  const now = Date.now();
  // The caller remains an active administrator. A temporary grant never counts as a permanent owner.
  const auditId = newId("aud");
  const audit = db.prepare(`INSERT INTO instance_access_audit (id, actor_id, target_id, action, reason, changed_at)
    SELECT ?, ?, u.id, ?, ?, ? FROM users u WHERE u.id = ? AND ${liveAdmin}
    AND EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id = u.id) = ?
    AND (? = 0 OR NOT EXISTS (
      SELECT 1 FROM members m WHERE m.user_id = u.id AND m.role = 'owner' AND NOT EXISTS (
        SELECT 1 FROM members other WHERE other.workspace_id = m.workspace_id AND other.role = 'owner'
        AND other.user_id <> u.id AND other.user_id NOT IN (SELECT user_id FROM suspended_accounts))))`)
    .bind(auditId, actor, data.suspended ? "suspend" : "restore", data.reason, now, user, session, actor,
      data.suspended ? 0 : 1, data.suspended ? 1 : 0);
  const actions = data.suspended ? [
    db.prepare("INSERT INTO suspended_accounts (user_id, suspended_at) SELECT ?, ? WHERE changes() = 1").bind(user, now),
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND changes() = 1").bind(user),
    db.prepare("DELETE FROM api_tokens WHERE user_id = ? AND EXISTS (SELECT 1 FROM instance_access_audit WHERE id = ?)").bind(user, auditId),
  ] : [db.prepare("DELETE FROM suspended_accounts WHERE user_id = ? AND changes() = 1").bind(user)];
  const [, result] = await db.batch([audit, ...actions]);
  if (!result.meta.changes) throw new HttpError(409, "Account status changed or a workspace needs another permanent owner");
  if (data.suspended) {
    const { results } = await db.prepare(`SELECT workspace_id FROM members WHERE user_id = ? UNION
      SELECT workspace_id FROM instance_access_audit WHERE target_id = ? AND expires_at > ?`).bind(user, user, now).all<{ workspace_id: string }>();
    for (const row of results) await refresh(c.env, row.workspace_id, user);
  }
  return c.json({ ok: true });
});

// A committed grant must not be resubmitted after a transient fanout failure.
// The socket lease check independently denies stale connections.
async function refresh(env: Env, ws: string, user: string) {
  try { await syncMembers(env, ws, user); }
  catch { console.error("Membership refresh failed"); }
}
