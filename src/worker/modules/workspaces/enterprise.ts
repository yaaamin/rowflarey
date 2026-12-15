import { Hono } from "hono";
import { z } from "zod";
import { baseAccess, HttpError, requireUser, stubFor, type AppContext, type Vars } from "../../access";
import { readable } from "../../../shared/reader";
import type { Env } from "../../env";

export const enterprise = new Hono<{ Bindings: Env; Variables: Vars }>();
const id = z.string().trim().min(1).max(128);
const unique = (ids: string[]) => new Set(ids).size === ids.length;
const table = z.object({ tableId: id, fieldIds: z.array(id).min(1).max(100), recordIds: z.union([z.literal("all"), z.array(z.number().int().positive()).max(1000)]) }).strict();
const policy = z.object({
  roles: z.array(z.object({ id, tables: z.array(table).min(1).max(50) }).strict()).max(50),
  groups: z.array(z.object({ id, roleId: id, userIds: z.array(id).max(1000) }).strict()).max(100),
  automations: z.array(z.object({ id, version: z.number().int().positive() }).strict()).max(100).default([]),
}).strict();
const change = z.union([
  z.object({ revision: id.nullable(), version: z.number().int().positive(), policy }).strict(),
  z.object({ revision: id, policy: z.null() }).strict(),
]);
type Stored = { version: number; roles: z.infer<typeof policy>["roles"]; groups: { id: string; roleId: string }[]; automations: z.infer<typeof policy>["automations"] };
const path = "/bases/:base/policy";

async function owner(c: AppContext) {
  c.header("Cache-Control", "private, no-store");
  const access = await baseAccess(c, c.req.param("base")!, "admin");
  if (!c.get("sessionId") || !await c.env.DB.prepare("SELECT 1 FROM members WHERE workspace_id=? AND user_id=? AND role='owner'")
    .bind(access.base.workspace_id, access.user.id).first()) throw new HttpError(403, "Permanent workspace ownership required");
  return access;
}

enterprise.get(path, async c => {
  const { base } = await owner(c);
  const db = c.env.DB;
  const [current, members, events] = await db.batch([
    db.prepare("SELECT policy,revision FROM enterprise_policies WHERE base_id=?").bind(base.id),
    db.prepare("SELECT group_id,user_id FROM enterprise_members WHERE base_id=?").bind(base.id),
    db.prepare("SELECT id,actor_id,action,occurred_at FROM enterprise_events WHERE base_id=? ORDER BY occurred_at DESC LIMIT 100").bind(base.id),
  ]);
  const row = current.results[0] as { policy: string; revision: string } | undefined;
  if (!row) return c.json({ revision: null, policy: null, events: events.results });
  const { version, ...saved } = JSON.parse(row.policy) as Stored;
  const memberships = members.results as { group_id: string; user_id: string }[];
  const groups = saved.groups.map(g => ({ ...g, userIds: memberships.filter(m => m.group_id === g.id).map(m => m.user_id) }));
  return c.json({ revision: row.revision, version, policy: { ...saved, groups }, events: events.results });
});

enterprise.put(path, async c => {
  const { base, user, stub } = await owner(c);
  const input = change.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new HttpError(400, "Invalid access policy");
  const { policy: next, revision } = input.data;
  const db = c.env.DB;
  const event = crypto.randomUUID();
  const assignments = next?.groups.flatMap(g => g.userIds.map(userId => [userId, g.id])) ?? [];
  // The event gates every write. Never remove an old restriction on a stale edit.
  const batch = [db.prepare(`INSERT INTO enterprise_events SELECT ?, ?, ?, b.id, ? FROM bases b
    JOIN members m ON m.workspace_id=b.workspace_id AND m.role='owner' AND m.user_id=?
    JOIN sessions s ON s.user_id=m.user_id AND s.id=? AND s.expires_at>unixepoch('subsec')*1000
    LEFT JOIN enterprise_policies p ON p.base_id=b.id WHERE b.id=? AND p.revision IS ?`)
    .bind(event, user.id, next ? "policy.save" : "policy.remove", Date.now(), user.id, c.get("sessionId")!, base.id, revision),
    db.prepare("DELETE FROM enterprise_policies WHERE base_id=? AND changes()=1").bind(base.id)];
  if (next) {
    if (!unique(next.roles.map(r => r.id)) || !unique(next.groups.map(g => g.id)) || !unique(assignments.map(a => a[0])) ||
        next.groups.some(g => !next.roles.some(r => r.id === g.roleId))) throw new HttpError(400, "Use distinct roles, groups and member assignments");
    const users = assignments.map(a => a[0]);
    if (users.length && await db.prepare("SELECT count(*) n FROM members WHERE workspace_id=? AND role!='owner' AND user_id IN (SELECT value FROM json_each(?))")
      .bind(base.workspace_id, JSON.stringify(users)).first<number>("n") !== users.length) throw new HttpError(400, "Choose current non-owner members");
    const schema = await stub.schema();
    if (!("version" in input.data) || input.data.version !== schema.version) throw new HttpError(409, "The schema changed. Reopen the policy and review the fields.");
    for (const role of next.roles) {
      if (!unique(role.tables.map(t => t.tableId))) throw new HttpError(400, "Duplicate table");
      for (const t of role.tables) {
        const permitted = new Set(schema.fields.filter(f => f.tableId === t.tableId && readable(f)).map(f => f.id));
        if (!unique(t.fieldIds) || t.fieldIds.some(f => !permitted.has(f))) throw new HttpError(400, "Choose plain fields of the selected table only");
      }
    }
    if (next.automations.length) {
      const { automations } = await stub.automationList(c.env.APP_URL || new URL(c.req.url).origin);
      if (next.automations.some(grant => !automations.some(a => a.id === grant.id && a.updatedAt === grant.version))) throw new HttpError(400, "Choose current automation versions");
    }
    const stored: Stored = { ...next, version: schema.version, groups: next.groups.map(({ id, roleId }) => ({ id, roleId })) };
    const json = JSON.stringify(stored);
    if (json.length + JSON.stringify(assignments).length > 100000) throw new HttpError(400, "Access policy too large");
    batch.push(db.prepare("INSERT INTO enterprise_policies SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM enterprise_events WHERE id=?)").bind(base.id, event, json, event),
      db.prepare(`INSERT INTO enterprise_members SELECT ?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM enterprise_policies WHERE revision=?)`).bind(base.id, base.workspace_id, JSON.stringify(assignments), event));
  }
  const [audit] = await db.batch(batch);
  if (!audit.meta.changes) throw new HttpError(409, "Reload the policy before saving");
  await c.env.BASE.get(c.env.BASE.idFromName(base.id)).disconnect();
  return c.json({ revision: next ? event : null });
});

// Group membership never bypasses an ordinary private base allowlist.
const readers = `FROM enterprise_members e JOIN bases b ON b.id=e.base_id AND b.workspace_id=e.workspace_id
  JOIN enterprise_policies p ON p.base_id=b.id WHERE e.user_id=?
  AND (NOT EXISTS (SELECT 1 FROM restricted_bases WHERE base_id=b.id) OR EXISTS
    (SELECT 1 FROM base_readers WHERE base_id=b.id AND user_id=e.user_id AND workspace_id=b.workspace_id))`;

export async function readerBases(c: AppContext, workspace: string) {
  if (!c.get("sessionId")) return [];
  const rows = await c.env.DB.prepare(`SELECT b.id,b.name,b.color,b.created_at ${readers} AND b.workspace_id=?`)
    .bind(requireUser(c).id, workspace).all<{ id: string; name: string; color: string; created_at: number }>();
  return rows.results.map(row => ({ ...row, reader: true, restricted: true }));
}

enterprise.get("/bases/:base/reader", async c => {
  c.header("Cache-Control", "private, no-store");
  const user = requireUser(c);
  const base = c.req.param("base");
  const missing = new HttpError(404, "Reader not available");
  if (!c.get("sessionId")) throw missing;
  const access = await c.env.DB.prepare(`SELECT p.policy, e.group_id ${readers} AND b.id=?`).bind(user.id, base).first<{ policy: string; group_id: string }>();
  if (!access) throw missing;
  const saved = JSON.parse(access.policy) as Stored;
  const group = saved.groups.find(g => g.id === access.group_id);
  const role = saved.roles.find(r => r.id === group?.roleId);
  const after = Number(c.req.query("after") ?? 0);
  if (!role || !Number.isSafeInteger(after) || after < 0) throw missing;
  const page = await stubFor(c.env, base).readerPage(saved.version, role.tables, c.req.query("tableId") ?? role.tables[0].tableId, after);
  if (!page) throw missing;
  return c.json(page);
});
