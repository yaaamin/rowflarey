import { Hono } from "hono";
import { z } from "zod";
import { tokenLevels } from "../../../shared/permissions";
import { baseAccess, HttpError, requireUser, type AppContext, type Vars } from "../../access";
import { newId } from "../../accounts";
import { clearCookie, randomToken, sha256 } from "../../auth";
import type { Env } from "../../env";
import { requireWorkspace } from "./access";

export const credentials = new Hono<{ Bindings: Env; Variables: Vars }>();

function session(c: AppContext) {
  c.header("Cache-Control", "private, no-store");
  const user = requireUser(c);
  if (!c.get("sessionId")) throw new HttpError(403, "A browser session is required");
  return user;
}

const policy = z.object({
  name: z.string().trim().max(120).optional(),
  workspaceId: z.string().min(1).max(128).optional(),
  baseId: z.string().min(1).max(128).optional(),
  level: z.enum(tokenLevels).optional(),
  days: z.number().int().min(1).max(365).default(90),
}).strict();

credentials.get("/tokens", async c => {
  const user = session(c);
  const { results } = await c.env.DB.prepare(`SELECT t.id, t.name, t.created_at, t.last_used_at,
    p.workspace_id, p.base_id, p.level, p.expires_at FROM api_tokens t JOIN token_policies p ON p.token_id = t.id
    WHERE t.user_id = ? ORDER BY t.created_at DESC`).bind(user.id).all();
  return c.json(results);
});

credentials.post("/tokens", async c => {
  const user = session(c);
  const parsed = policy.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "Invalid token policy");
  const { workspaceId, baseId, name, days, level } = parsed.data;
  if (baseId && !workspaceId) throw new HttpError(400, "Select a workspace for this base");
  if (workspaceId) {
    await requireWorkspace(c, workspaceId, "viewer");
    if (baseId && (await baseAccess(c, baseId, "read")).base.workspace_id !== workspaceId) throw new HttpError(404, "Base not found");
  }
  // Name-only clients retain the original data API behavior, with a finite lifetime.
  const limit = level ?? (workspaceId ? "read" : "schema");
  const token = "rf_" + randomToken(24);
  const id = newId("tok");
  const now = Date.now();
  const expiresAt = now + days * 86400000;
  const db = c.env.DB;
  const [created] = await db.batch([
    db.prepare(`INSERT INTO api_tokens (id, user_id, name, token_hash, created_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?)`)
      .bind(id, user.id, name || "API token", await sha256(token), now, c.get("sessionId")!, user.id, now),
    db.prepare(`INSERT INTO token_policies (token_id, workspace_id, base_id, level, expires_at)
      SELECT ?, ?, ?, ?, ? WHERE changes() = 1`).bind(id, workspaceId ?? null, baseId ?? null, limit, expiresAt),
    db.prepare(`INSERT INTO strong_tokens(token_id, provider) SELECT ?, provider FROM strong_sessions
      WHERE session_id = ? AND changes() = 1`).bind(id, c.get("sessionId")!),
  ]);
  if (!created.meta.changes) throw new HttpError(401, "Sign in required");
  return c.json({ id, token, expiresAt });
});

credentials.delete("/tokens/:id", async c => {
  const user = session(c);
  const id = c.req.param("id");
  await c.env.DB.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").bind(id, user.id).run();
  await disconnectCredential(c.env, user.id, id);
  return c.json({ ok: true });
});

// Never send the cookie or its authentication hash to the directory UI.
async function sessionList(c: AppContext) {
  const user = session(c);
  const { results } = await c.env.DB.prepare(`SELECT id, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY expires_at DESC`)
    .bind(user.id, Date.now()).all<{ id: string; expires_at: number }>();
  return Promise.all(results.map(async row => ({ key: row.id, id: await sha256(`revoke:${row.id}`),
    current: row.id === c.get("sessionId"), expiresAt: row.expires_at })));
}

credentials.get("/sessions", async c => c.json((await sessionList(c)).map(({ id, current, expiresAt }) => ({ id, current, expiresAt }))));

credentials.delete("/sessions/:id", async c => {
  const user = session(c);
  const item = (await sessionList(c)).find(row => row.id === c.req.param("id"));
  if (!item) throw new HttpError(404, "Session not found");
  await revokeSession(c.env, user.id, item.key);
  if (item.current) c.header("Set-Cookie", clearCookie(new URL(c.req.url).protocol === "https:"));
  return c.json({ ok: true });
});

export async function revokeSession(env: Env, userId: string, key: string) {
  await env.DB.prepare("DELETE FROM sessions WHERE id = ? AND user_id = ?").bind(key, userId).run();
  await disconnectCredential(env, userId, key);
}

async function disconnectCredential(env: Env, userId: string, key: string) {
  // Temporary grant history still identifies affected workspaces after the session cascades away.
  const { results } = await env.DB.prepare(`SELECT id FROM bases WHERE workspace_id IN (
    SELECT workspace_id FROM members WHERE user_id = ? UNION
    SELECT workspace_id FROM instance_access_audit WHERE target_id = ? AND expires_at > ?)`)
    .bind(userId, userId, Date.now()).all<{ id: string }>();
  await Promise.allSettled(results.map(row => env.BASE.get(env.BASE.idFromName(row.id)).disconnect(userId, key)));
}
