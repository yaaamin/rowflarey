import { z } from "zod";
import { can, effectiveRole } from "../../../shared/permissions";
import { HttpError, requireUser, type AppContext } from "../../access";
import { workspaceRole } from "./repository";

const workspaceId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

export async function requireWorkspace(c: AppContext, wsId: string, need: "viewer" | "owner" | "members" | "createBase") {
  const user = requireUser(c);
  // Malformed, unknown and inaccessible workspace IDs have the same response.
  if (!workspaceId.safeParse(wsId).success) throw new HttpError(404, "Workspace not found");
  const policy = c.get("policy");
  const membership = await workspaceRole(c.env, wsId, user.id, c.get("sessionId"));
  if (!membership || (policy?.workspaceId && policy.workspaceId !== wsId)) throw new HttpError(404, "Workspace not found");
  const role = effectiveRole(membership, policy);
  if (!can(role, need === "viewer" ? "read" : need === "owner" ? "admin" : need)) throw new HttpError(403, "You do not have permission to do that");
  return { user, role };
}
