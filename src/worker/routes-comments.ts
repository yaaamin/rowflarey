// Record comments, mentions and activity for the web app. Browser sessions only: REST v1, MCP and
// service accounts do not reach these routes.
import { Hono } from "hono";
import { baseAccess, HttpError, type AppContext, type BaseAccess, type Vars } from "./access";
import type { Env } from "./env";
import { can } from "../shared/permissions";
import { MENTION, mentionsIn, type CommentOp } from "./base/comments";
import { failure } from "./hosting";
import { deliverMentions, withdrawComment } from "./notifications";

export const commentRoutes = new Hono<{ Bindings: Env; Variables: Vars }>();

export interface Mentionable {
  id: string;
  name: string;
  email: string;
}

/**
 * Members who can open the base now: not suspended; owners only under an enterprise data policy; owners and
 * base readers of a restricted base. Pending invites, service accounts and session-only grants are not listed.
 */
export async function mentionable(env: Env, workspaceId: string, baseId: string, filter: { ids?: string[]; query?: string } = {}): Promise<Mentionable[]> {
  const clauses = [
    "m.workspace_id = ?",
    "NOT EXISTS (SELECT 1 FROM suspended_accounts x WHERE x.user_id = u.id)",
    "(m.role = 'owner' OR NOT EXISTS (SELECT 1 FROM enterprise_policies e WHERE e.base_id = ?))",
    "(m.role = 'owner' OR NOT EXISTS (SELECT 1 FROM restricted_bases r WHERE r.base_id = ?) OR EXISTS (SELECT 1 FROM base_readers br WHERE br.base_id = ? AND br.user_id = u.id AND br.workspace_id = m.workspace_id))",
  ];
  const args: unknown[] = [workspaceId, baseId, baseId, baseId];
  if (filter.ids) {
    if (!filter.ids.length) return [];
    clauses.push("u.id IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify(filter.ids));
  }
  const q = filter.query?.trim().toLowerCase();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
    clauses.push("(lower(u.name) LIKE ? ESCAPE '\\' OR lower(u.email) LIKE ? ESCAPE '\\')");
    args.push(like, like);
  }
  const { results } = await env.DB.prepare(`SELECT u.id, u.name, u.email FROM members m JOIN users u ON u.id = m.user_id
    WHERE ${clauses.join(" AND ")} ORDER BY lower(u.name), u.id LIMIT ?`)
    .bind(...args, filter.ids ? filter.ids.length : 20)
    .all<Mentionable>();
  return results;
}

async function body<T>(c: AppContext): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

async function access(c: AppContext): Promise<BaseAccess> {
  if (c.get("via") !== "session") throw new HttpError(403, "Comments require a browser session");
  return baseAccess(c, c.req.param("base") ?? "", "read");
}

const rowId = (c: AppContext) => {
  const id = Number(c.req.param("row"));
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Record not found");
  return id;
};
const before = (c: AppContext) => {
  const v = c.req.query("before");
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, "Invalid cursor");
  return n;
};
function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: string; status?: number }): T {
  if (!r.ok) throw failure(r, 400);
  return r.value;
}

async function change(c: AppContext, a: BaseAccess, op: CommentOp, text?: string) {
  const ids = text === undefined ? [] : mentionsIn(text);
  const allowed = ids.length ? (await mentionable(c.env, a.base.workspace_id, a.base.id, { ids })).map(m => m.id) : [];
  const res = unwrap(await a.stub.commentOp(a.actor, op, allowed, can(a.role, "members")));
  if (op.op === "delete") await withdrawComment(c.env, a.base.id, res.comment.id);
  else if (res.mentioned.length) {
    await deliverMentions(c.env, {
      workspaceId: a.base.workspace_id, base: { id: a.base.id, name: a.base.name, restricted: a.restricted }, actor: a.actor, change: res,
      origin: (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, ""), stub: a.stub, waitUntil: p => c.executionCtx.waitUntil(p),
    });
  }
  return res;
}

commentRoutes.get("/bases/:base/mentionable", async c => {
  const a = await access(c);
  c.header("Cache-Control", "private, no-store");
  return c.json({ people: await mentionable(c.env, a.base.workspace_id, a.base.id, { query: (c.req.query("q") ?? "").slice(0, 100) }) });
});

commentRoutes.get("/bases/:base/records/:table/:row/comments", async c => {
  const a = await access(c);
  c.header("Cache-Control", "private, no-store");
  return c.json(unwrap(await a.stub.comments(c.req.param("table"), rowId(c), before(c))));
});

// Resolve a mention preview only after checking the viewer's current record access.
commentRoutes.get("/bases/:base/records/:table/:row/comments/:id", async c => {
  const a = await access(c);
  c.header("Cache-Control", "private, no-store");
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, "Comment not found");
  const comment = unwrap(await a.stub.commentDetail(c.req.param("table"), rowId(c), id));
  const people = await mentionable(c.env, a.base.workspace_id, a.base.id, { ids: comment.mentions });
  const names = new Map(people.map(person => [person.id, person.name]));
  return c.json({ message: comment.body.replace(MENTION, (_, userId: string) => `@${names.get(userId) ?? "someone"}`) });
});

commentRoutes.post("/bases/:base/records/:table/:row/comments", async c => {
  const a = await access(c);
  const b = await body<{ body?: unknown; parentId?: unknown }>(c);
  const text = typeof b.body === "string" ? b.body : "";
  const parentId = b.parentId === undefined || b.parentId === null ? null : Number(b.parentId);
  if (parentId !== null && !Number.isSafeInteger(parentId)) throw new HttpError(400, "Invalid parentId");
  const res = await change(c, a, { op: "add", tableId: c.req.param("table"), rowId: rowId(c), parentId, body: text }, text);
  return c.json({ comment: res.comment }, 201);
});

commentRoutes.patch("/bases/:base/comments/:id", async c => {
  const a = await access(c);
  const b = await body<{ body?: unknown }>(c);
  const text = typeof b.body === "string" ? b.body : "";
  const res = await change(c, a, { op: "edit", id: Number(c.req.param("id")), body: text }, text);
  return c.json({ comment: res.comment });
});

commentRoutes.delete("/bases/:base/comments/:id", async c => {
  const a = await access(c);
  const res = await change(c, a, { op: "delete", id: Number(c.req.param("id")) });
  return c.json({ comment: res.comment });
});

commentRoutes.get("/bases/:base/records/:table/:row/activity", async c => {
  const a = await access(c);
  c.header("Cache-Control", "private, no-store");
  return c.json(unwrap(await a.stub.activity(c.req.param("table"), rowId(c), before(c))));
});
