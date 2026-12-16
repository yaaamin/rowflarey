// Request context helpers shared by the app routes and the public API.
import type { Context } from "hono";
import { membershipQuery, serviceQuery, visibleBase } from "./modules/workspaces/repository";
import { can, effectiveRole, type TokenPolicy } from "../shared/permissions";
import type { BaseRow } from "../shared/workspaces";
import type { Env } from "./env";
import type { User } from "./auth";
import type { Actor } from "./base/store";
import type { BaseDO } from "./base-do";
import type { Member, Role } from "../shared/types";

/** RPC view of the Base Durable Object (workers-types maps `unknown` payloads to never, so type it directly). */
export type BaseStub = {
  [K in "readerPage" | "init" | "destroy" | "setMembers" | "schema" | "query" | "formulaPage" | "rows" | "sharedPage" | "sharedFile" | "explainPath" | "aggregate" | "aggregateRecords" | "exportCsv" | "findTable" | "rowOp" | "schemaOp" | "startAirtableImport" | "submitBulk" | "bulkStatus" | "cancelBulk" | "retryMaintenance" | "automationList" | "automationOp" | "automationRuns" | "webhook" | "runButton" | "testRun" | "retryRun" | "aiWake" | "aiGenerate" | "aiStop" | "aiStatus" | "aiPreview" | "checkRoom" | "noteFile" | "storageScan" | "filesSwept" | "usageSummary" | "planChanged" | "comments" | "commentDetail" | "commentOp" | "activity" | "notifyUsers"]: BaseDO[K] extends (...a: infer A) => infer R
    ? (...a: A) => Promise<Awaited<R>>
    : never;
} & { fetch(req: Request): Promise<Response> };

export type Vars = { requestId: string; user: User | null; via: "session" | "token" | null; sessionId?: string; tokenId?: string; service?: boolean; policy?: TokenPolicy };
export type AppContext = Context<{ Bindings: Env; Variables: Vars }>;

export type BasePermission = "read" | "write" | "schema" | "automation" | "share" | "admin";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function requireUser(c: AppContext): User {
  const u = c.get("user");
  if (!u) throw new HttpError(401, "Sign in required");
  return u;
}

export async function workspaceMembers(env: Env, wsId: string): Promise<Member[]> {
  const { results } = await env.DB.prepare("SELECT u.id, u.name, u.email, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at")
    .bind(wsId)
    .all<Member>();
  return results;
}

export const stubFor = (env: Env, baseId: string) => env.BASE.get(env.BASE.idFromName(baseId)) as unknown as BaseStub;

export interface BaseAccess {
  user: User;
  role: Role;
  base: { id: string; workspace_id: string; name: string; color: string };
  writable: boolean;
  restricted: boolean;
  stub: BaseStub;
  actor: Actor;
}

export async function accessibleBases(c: AppContext, filter: { workspaceId?: string; baseId?: string } = {}) {
  const user = requireUser(c);
  const policy = c.get("policy");
  if (c.get("via") === "token" && !policy) throw new HttpError(403, "Token policy required");
  const service = c.get("service");
  const clauses = ["m.user_id = ?", service ? "m.base_id = b.id AND r.base_id IS NULL" : visibleBase];
  clauses.push("(m.role = 'owner' OR NOT EXISTS (SELECT 1 FROM enterprise_policies e WHERE e.base_id=b.id))");
  const args = service ? [c.get("tokenId") ?? "", Date.now(), user.id] : [c.get("sessionId") ?? "", user.id];
  for (const id of [filter.workspaceId, policy?.workspaceId]) {
    if (id !== undefined && id !== null) { clauses.push("b.workspace_id = ?"); args.push(id); }
  }
  for (const id of [filter.baseId, policy?.baseId]) {
    if (id !== undefined && id !== null) { clauses.push("b.id = ?"); args.push(id); }
  }
  const { results } = await c.env.DB.prepare(`${service ? serviceQuery : membershipQuery}
    SELECT b.id, b.name, b.color, b.created_at, b.workspace_id, w.name workspace, m.role, r.base_id IS NOT NULL restricted
    FROM bases b JOIN workspaces w ON w.id = b.workspace_id JOIN access_members m ON m.workspace_id = b.workspace_id
    LEFT JOIN private_bases r ON r.base_id = b.id WHERE ${clauses.join(" AND ")} ORDER BY b.created_at`)
    .bind(...args).all<Omit<BaseRow, "restricted"> & { workspace_id: string; workspace: string; role: Role; restricted: number }>();
  return results.filter(row => can(row.role, "read")).map(row => ({ ...row, role: effectiveRole(row.role, policy) }));
}

export async function baseAccess(c: AppContext, baseId: string, need: BasePermission): Promise<BaseAccess> {
  const user = requireUser(c);
  if (!baseId) throw new HttpError(404, "Base not found");
  const [row] = await accessibleBases(c, { baseId });
  if (!row) throw new HttpError(404, "Base not found");
  const writable = can(row.role, "write");
  if (!can(row.role, need)) throw new HttpError(403, writable ? "You do not have permission to do that" : "You have read-only access to this base");
  if (row.restricted && need === "share") throw new HttpError(403, "Restricted bases cannot be shared publicly");
  return {
    user,
    role: row.role,
    base: { id: row.id, workspace_id: row.workspace_id, name: row.name, color: row.color },
    writable,
    restricted: !!row.restricted,
    stub: stubFor(c.env, baseId),
    actor: { userId: user.id, name: user.name, schemaWrite: can(row.role, "schema") },
  };
}

