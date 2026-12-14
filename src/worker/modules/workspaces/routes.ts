import { Hono } from "hono";
import { accessibleBases, HttpError, requireUser, workspaceMembers, type Vars } from "../../access";
import type { Env } from "../../env";
import { hosting } from "../../hosting";
import { workspaceUsage } from "../../limits";
import { requireWorkspace } from "./access";
import { listWorkspaces } from "./repository";

export const workspaceReads = new Hono<{ Bindings: Env; Variables: Vars }>();

workspaceReads.get("/workspaces", async c => c.json(await listWorkspaces(c.env, requireUser(c).id, c.get("sessionId"), c.get("policy"))));

workspaceReads.get("/workspaces/:ws/members", async c => {
  const id = c.req.param("ws");
  await requireWorkspace(c, id, "viewer");
  return c.json(await workspaceMembers(c.env, id));
});

workspaceReads.get("/workspaces/:ws/bases", async c => {
  const id = c.req.param("ws");
  await requireWorkspace(c, id, "viewer");
  const rows = await accessibleBases(c, { workspaceId: id });
  return c.json(rows.map(({ id, name, color, created_at, restricted }) => ({ id, name, color, created_at, ...(restricted ? { restricted: true } : {}) })));
});

workspaceReads.get("/workspaces/:ws/usage", async c => {
  const id = c.req.param("ws");
  await requireWorkspace(c, id, "viewer");
  return c.json(await workspaceUsage(c.env, id));
});

workspaceReads.get("/workspaces/:ws/billing", async c => {
  const id = c.req.param("ws");
  const { user } = await requireWorkspace(c, id, "viewer");
  const billing = hosting().billing;
  if (!billing) throw new HttpError(404, "Not found");
  return c.json(await billing(c.env, id, user.id));
});
