import type { Role } from "../../../shared/types";
import type { WorkspaceInfo } from "../../../shared/workspaces";
import type { TokenPolicy } from "../../../shared/permissions";
import type { Env } from "../../env";

/** Bind the session hash first. Bearer tokens never inherit a temporary grant. */
export const membershipQuery = `WITH grants AS (
  SELECT * FROM live_workspace_grants WHERE session_id = ?
), access_members AS (
  SELECT m.workspace_id, m.user_id, m.role FROM members m
  WHERE NOT EXISTS (SELECT 1 FROM grants g WHERE g.workspace_id = m.workspace_id AND g.user_id = m.user_id)
  UNION ALL SELECT workspace_id, user_id, role FROM grants
)`;

// Recheck credential replacement, revocation and expiry at the resource boundary.
export const serviceQuery = `WITH access_members AS (
  SELECT workspace_id, base_id, id user_id, CASE level WHEN 'write' THEN 'editor' ELSE 'viewer' END role
  FROM service_accounts WHERE credential_id = ? AND revoked_at IS NULL AND expires_at > ?
)`;

export async function listWorkspaces(env: Env, userId: string, sessionId = "", policy?: TokenPolicy) {
  const { results } = await env.DB.prepare(
    `${membershipQuery} SELECT w.id, w.name, m.role,
      EXISTS (SELECT 1 FROM grants g WHERE g.workspace_id = w.id AND g.user_id = m.user_id) AS temporary
      FROM access_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.created_at`,
  ).bind(sessionId, userId).all<Omit<WorkspaceInfo, "temporary"> & { temporary: number }>();
  // This is the account's membership list, not the token's base permissions.
  return results.filter(w => !policy?.workspaceId || policy.workspaceId === w.id)
    .map(({ temporary, ...workspace }): WorkspaceInfo => temporary ? { ...workspace, temporary: true } : workspace);
}

export async function workspaceRole(env: Env, wsId: string, userId: string, sessionId = "") {
  const row = await env.DB.prepare(`${membershipQuery} SELECT role FROM access_members WHERE workspace_id = ? AND user_id = ?`)
    .bind(sessionId, wsId, userId).first<{ role: Role }>();
  return row?.role ?? null;
}

// This predicate is shared by discovery and direct access. Owners retain a recovery path.
export const visibleBase = `(m.role = 'owner' OR r.base_id IS NULL OR EXISTS (
  SELECT 1 FROM base_readers br WHERE br.base_id = b.id AND br.workspace_id = b.workspace_id AND br.user_id = m.user_id
))`;
