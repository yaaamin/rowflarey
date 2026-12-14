import type { Role } from "./types";

export const roles = ["viewer", "editor", "creator", "admin", "owner"] as const;
export const tokenLevels = ["read", "write", "schema"] as const;
export type TokenLevel = typeof tokenLevels[number];
export interface TokenPolicy {
  workspaceId: string | null;
  baseId: string | null;
  level: TokenLevel;
  expiresAt: number | null;
}

const read = ["read"] as const;
const edit = [...read, "write"] as const;
const create = [...edit, "schema", "automation", "share", "createBase"] as const;
const administer = [...create, "members"] as const;
const own = [...administer, "admin"] as const;
export type Capability = typeof own[number];
const permissions: Record<Role, readonly Capability[]> = {
  viewer: read, editor: edit, creator: create, admin: administer, owner: own,
};

export function can(role: Role, capability: Capability) {
  return Object.hasOwn(permissions, role) && permissions[role].includes(capability);
}

/** A bearer credential never conveys membership or base administration. */
export function effectiveRole(role: Role, policy?: TokenPolicy): Role {
  if (!policy) return role;
  if (policy.level === "schema" && can(role, "schema")) return "creator";
  if (policy.level !== "read" && can(role, "write")) return "editor";
  return "viewer";
}

export function permissionLevel(role: Role) {
  return can(role, "schema") ? "create" : can(role, "write") ? "edit" : "read";
}
