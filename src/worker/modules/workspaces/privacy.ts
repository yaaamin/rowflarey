import { Hono } from "hono";
import { z } from "zod";
import { baseAccess, HttpError, workspaceMembers, type Vars } from "../../access";
import type { Env } from "../../env";

export const privacy = new Hono<{ Bindings: Env; Variables: Vars }>();
const selection = z.object({ restricted: z.boolean(), userIds: z.array(z.string().min(1)).max(10000) }).strict();

privacy.get("/bases/:base/access", async c => {
  const a = await baseAccess(c, c.req.param("base"), "admin");
  c.header("Cache-Control", "private, no-store");
  const members = await workspaceMembers(c.env, a.base.workspace_id);
  const { results } = await c.env.DB.prepare("SELECT user_id FROM base_readers WHERE base_id = ?").bind(a.base.id).all<{ user_id: string }>();
  const enterprise = !!await c.env.DB.prepare("SELECT 1 FROM enterprise_policies WHERE base_id=?").bind(a.base.id).first();
  const restricted = enterprise ? !!await c.env.DB.prepare("SELECT 1 FROM restricted_bases WHERE base_id=?").bind(a.base.id).first() : a.restricted;
  return c.json({ restricted, ...(enterprise ? { enterprise } : {}), members, userIds: results.map(row => row.user_id) });
});

privacy.put("/bases/:base/access", async c => {
  const a = await baseAccess(c, c.req.param("base"), "admin");
  const input = selection.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new HttpError(400, "Invalid base access settings");
  const { restricted, userIds } = input.data;
  const db = c.env.DB;
  const ids = [...new Set(userIds)];
  const ws = a.base.workspace_id;
  const id = a.base.id;
  if (restricted && ids.length) {
    const n = await db.prepare("SELECT count(*) n FROM members WHERE workspace_id = ? AND user_id IN (SELECT value FROM json_each(?))")
      .bind(ws, JSON.stringify(ids)).first<number>("n");
    if (n !== ids.length) throw new HttpError(400, "Choose current workspace members only");
  }
  // Replacing the restriction cascades to the old allowlist inside the same transaction.
  const batch = [db.prepare("DELETE FROM restricted_bases WHERE base_id = ?").bind(id)];
  if (restricted) batch.push(
    db.prepare("INSERT INTO restricted_bases (base_id) VALUES (?)").bind(id),
    db.prepare("INSERT INTO base_readers (base_id, workspace_id, user_id) SELECT ?, ?, value FROM json_each(?)").bind(id, ws, JSON.stringify(ids)),
  );
  await db.batch(batch);
  await c.env.BASE.get(c.env.BASE.idFromName(id)).disconnect();
  return c.json({ ok: true });
});
