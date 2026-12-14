import { HttpError, type AppContext } from "../../access";
import { syncMembers } from "../../accounts";
import type { Role } from "../../../shared/types";

/** Guard the last active permanent owner in the mutation itself, not a preceding count. */
export async function changeMember(c: AppContext, ws: string, user: string, role: Role | null, caller: Role) {
  const db = c.env.DB;
  if (user === c.get("user")?.id && role !== null && await db.prepare(
    "SELECT 1 FROM live_workspace_grants WHERE workspace_id = ? AND session_id = ?",
  ).bind(ws, c.get("sessionId") ?? "").first()) {
    throw new HttpError(403, "End temporary access before changing your own membership");
  }
  const remainingOwner = `EXISTS (SELECT 1 FROM members other WHERE other.workspace_id = members.workspace_id
    AND other.role = 'owner' AND other.user_id <> members.user_id
    AND other.user_id NOT IN (SELECT user_id FROM suspended_accounts))`;
  const target = caller === "owner" || (role === null && user === c.get("user")?.id) ? "" : " AND role NOT IN ('owner', 'admin')";
  const where = `workspace_id = ? AND user_id = ?${target} AND (role <> 'owner' OR ${remainingOwner})`;
  const mutation = role === null
    ? db.prepare(`DELETE FROM members WHERE ${where}`).bind(ws, user)
    : db.prepare(`UPDATE members SET role = ? WHERE ${role === "owner" ? "workspace_id = ? AND user_id = ?" : where}`).bind(role, ws, user);
  const [result] = await db.batch([
    mutation,
    db.prepare(`DELETE FROM workspace_grants WHERE workspace_id = ? AND session_id IN
      (SELECT id FROM sessions WHERE user_id = ?) AND changes() = 1`).bind(ws, user),
  ]);
  if (!result.meta.changes) throw new HttpError(400, "Membership not found or a workspace needs at least one owner");
  await syncMembers(c.env, ws, user);
}
