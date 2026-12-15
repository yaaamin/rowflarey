import type { Presence, Role } from "../../../shared/types";
import { strongProvider } from "../../auth";
import type { Env } from "../../env";

// The attachment survives hibernation. Only `presence` is safe to broadcast.
export interface SocketAccess {
  presence: Presence;
  credential: string;
  kind: string;
  role: Role;
  refreshAt: number;
  deadline: number;
}

export type SocketIdentity = Pick<SocketAccess, "credential" | "kind" | "presence">;

/** One batched read per group of sockets, never one lookup per broadcast. */
async function currentAccess(env: Env, workspace: string, base: string, keys: string[][]) {
  const now = Date.now();
  const provider = strongProvider(env);
  const { results } = await env.DB.prepare(`WITH clients AS (
    SELECT key AS idx, json_extract(value, '$[0]') AS credential, json_extract(value, '$[1]') AS kind,
      json_extract(value, '$[2]') AS user_id FROM json_each(?)
    ) SELECT c.idx, p.level, coalesce(g.role, m.role) AS role, coalesce(s.expires_at, p.expires_at) session_end, g.expires_at grant_end
    FROM clients c
    LEFT JOIN sessions s ON c.kind = 'session' AND s.id = c.credential AND s.user_id = c.user_id
    LEFT JOIN api_tokens t ON c.kind = 'token' AND t.id = c.credential AND t.user_id = c.user_id
    LEFT JOIN token_policies p ON p.token_id = t.id AND (p.workspace_id IS NULL OR p.workspace_id = ?)
      AND (p.base_id IS NULL OR p.base_id = ?)
    LEFT JOIN members m ON m.user_id = c.user_id AND m.workspace_id = ?
    LEFT JOIN live_workspace_grants g ON g.session_id = s.id AND g.workspace_id = ?
    LEFT JOIN restricted_bases r ON r.base_id = ?
    WHERE coalesce(s.expires_at, p.expires_at) > ? AND (g.role IS NOT NULL OR m.role IS NOT NULL)
    AND (r.base_id IS NULL OR coalesce(g.role, m.role) = 'owner' OR EXISTS (
      SELECT 1 FROM base_readers br WHERE br.base_id = r.base_id AND br.user_id = c.user_id AND br.workspace_id = ?))
    AND (coalesce(g.role,m.role)='owner' OR NOT EXISTS (SELECT 1 FROM enterprise_policies WHERE base_id=?))
    AND (?='' OR EXISTS (SELECT 1 FROM strong_sessions WHERE session_id=s.id AND provider=?)
      OR EXISTS (SELECT 1 FROM strong_tokens WHERE token_id=t.id AND provider=?))
    AND NOT EXISTS (SELECT 1 FROM suspended_accounts x WHERE x.user_id = c.user_id)`)
    .bind(JSON.stringify(keys), workspace, base, workspace, workspace, base, now, workspace, base, provider, provider, provider)
    .all<{ idx: number; level: string | null; role: Role; session_end: number | null; grant_end: number | null }>();
  return { results, now };
}

export async function jobRole(env: Env, workspace: string, base: string, user: string, credential: string, kind = "session") {
  const { results } = await currentAccess(env, workspace, base, [[credential, kind, user]]);
  if (kind === "token" && results[0]?.level !== "schema") return undefined;
  return results[0]?.role;
}

export async function authorizeSockets(env: Env, workspace: string, base: string, identities: SocketIdentity[]) {
  const keys = identities.map(({ credential, kind, presence }) => [credential, kind, presence.userId]);
  const { results, now } = await currentAccess(env, workspace, base, keys);
  const authorized = new Map<number, SocketAccess>();
  for (const row of results) {
    const deadline = Math.min(now + 60000, row.session_end ?? Infinity, row.grant_end ?? Infinity);
    authorized.set(row.idx, { ...identities[row.idx], role: row.role, refreshAt: Math.min(deadline, now + 45000), deadline });
  }
  return authorized;
}

export function activeSocket(ws: WebSocket): SocketAccess | null {
  if (ws.readyState !== WebSocket.OPEN) return null;
  const access = ws.deserializeAttachment() as SocketAccess | null;
  if (access?.presence && access.deadline > Date.now()) return access;
  ws.close(4403, "Refresh access");
  return null;
}
