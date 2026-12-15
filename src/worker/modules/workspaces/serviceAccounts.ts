import { Hono } from "hono";
import { z } from "zod";
import { HttpError, requireUser, type AppContext, type Vars } from "../../access";
import { newId } from "../../accounts";
import { randomToken, sha256 } from "../../auth";
import type { Env } from "../../env";

export const serviceAccounts = new Hono<{ Bindings: Env; Variables: Vars }>();
const prefix = "rfsvc_";

// Only the REST middleware calls this. Service accounts have no users or sessions.
export async function serviceAuth(env: Env, secret: string) {
  const row = await env.DB.prepare(`SELECT id, name, workspace_id, base_id, credential_id, level, expires_at
    FROM service_accounts WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`)
    .bind(await sha256(secret), Date.now()).first<{ id: string; name: string; workspace_id: string;
      base_id: string; credential_id: string; level: "read" | "write"; expires_at: number }>();
  if (!row) return null;
  return { user: { id: row.id, name: row.name, email: "" }, via: "token" as const,
    tokenId: row.credential_id, sessionId: undefined,
    policy: { workspaceId: row.workspace_id, baseId: row.base_id, level: row.level, expiresAt: row.expires_at } };
}

export function serviceSecret(c: AppContext) {
  const header = c.req.header("Authorization");
  return header?.startsWith(`Bearer ${prefix}`) ? header.slice(7).trim() : undefined;
}

// Temporary instance grants must not mint independent, long lived credentials.
const owner = `EXISTS (SELECT 1 FROM members m JOIN sessions s ON s.user_id = m.user_id
  WHERE m.workspace_id = ? AND m.role = 'owner' AND m.user_id = ? AND s.id = ? AND s.expires_at > ?
  AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id = m.user_id))`;

async function authorize(c: AppContext) {
  c.header("Cache-Control", "private, no-store");
  const actor = requireUser(c).id;
  const ws = c.req.param("ws")!;
  const session = c.get("sessionId");
  if (!session || !await c.env.DB.prepare(`SELECT 1 WHERE ${owner}`).bind(ws, actor, session, Date.now()).first()) {
    throw new HttpError(403, "A permanent workspace owner session is required");
  }
  return { ws, actor, session };
}

const path = "/workspaces/:ws/service-accounts";
serviceAccounts.get(path, async c => {
  const { ws } = await authorize(c);
  const db = c.env.DB;
  const [accounts, events] = await db.batch([
    db.prepare(`SELECT a.id, a.name, a.base_id, a.level, a.expires_at, r.base_id IS NOT NULL restricted
      FROM service_accounts a LEFT JOIN private_bases r ON r.base_id = a.base_id
      WHERE a.workspace_id = ? AND a.revoked_at IS NULL ORDER BY a.name, a.id`).bind(ws),
    db.prepare(`SELECT actor_id, account_id, action, base_id, level, expires_at, created_at
      FROM service_events WHERE workspace_id = ? ORDER BY id DESC LIMIT 100`).bind(ws),
  ]);
  return c.json({ accounts: accounts.results, events: events.results });
});

const lifetime = z.object({ days: z.number().int().min(1).max(365).default(90) }).strict();
const grant = lifetime.extend({ name: z.string().trim().min(1).max(120), baseId: z.string().min(1).max(128),
  level: z.enum(["read", "write"]).default("read") });
const available = `EXISTS (SELECT 1 FROM bases b WHERE b.id = service_accounts.base_id
  AND b.workspace_id = service_accounts.workspace_id AND NOT EXISTS (SELECT 1 FROM private_bases WHERE base_id = b.id))`;

async function change(c: AppContext, action: "create" | "rotate" | "revoke") {
  const { ws, actor, session } = await authorize(c);
  const db = c.env.DB;
  const body = action === "revoke" ? null : await c.req.json().catch(() => null);
  const now = Date.now();
  const guard = [ws, actor, session, now];
  const id = action === "create" ? newId("svc") : c.req.param("id")!;
  let mutation: D1PreparedStatement;
  let issued: { id: string; token: string; expiresAt: number } | undefined;
  if (action === "revoke") {
    mutation = db.prepare(`UPDATE service_accounts SET token_hash = NULL, revoked_at = ?
      WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL AND ${owner}`).bind(now, id, ws, ...guard);
  } else {
    const parsed = action === "create"
      ? { action, ...grant.safeParse(body) } as const
      : { action, ...lifetime.safeParse(body) } as const;
    if (!parsed.success) throw new HttpError(400, "Invalid service account policy");
    const expiresAt = now + parsed.data.days * 86400000;
    const token = prefix + randomToken();
    const credential = [newId("key"), await sha256(token), expiresAt];
    issued = { id, token, expiresAt };
    if (parsed.action === "create") {
      const { baseId, name, level } = parsed.data;
      mutation = db.prepare(`INSERT INTO service_accounts
        (id, workspace_id, base_id, name, level, credential_id, token_hash, expires_at)
        SELECT ?, workspace_id, id, ?, ?, ?, ?, ? FROM bases WHERE id = ? AND workspace_id = ?
        AND NOT EXISTS (SELECT 1 FROM private_bases WHERE base_id = bases.id) AND ${owner}`)
        .bind(id, name, level, ...credential, baseId, ws, ...guard);
    } else {
      mutation = db.prepare(`UPDATE service_accounts SET credential_id = ?, token_hash = ?, expires_at = ?
        WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL AND ${available} AND ${owner}`)
        .bind(...credential, id, ws, ...guard);
    }
  }
  const [result] = await db.batch([mutation, db.prepare(`INSERT INTO service_events
    (workspace_id, account_id, actor_id, action, base_id, level, expires_at, created_at)
    SELECT workspace_id, id, ?, ?, base_id, level, expires_at, ? FROM service_accounts
    WHERE id = ? AND workspace_id = ? AND changes() = 1`).bind(actor, action, now, id, ws)]);
  if (!result.meta.changes) throw new HttpError(404, "Service account or base unavailable");
  return c.json(issued ?? { ok: true });
}

serviceAccounts.post(path, c => change(c, "create"));
serviceAccounts.post(`${path}/:id/rotate`, c => change(c, "rotate"));
serviceAccounts.delete(`${path}/:id`, c => change(c, "revoke"));
