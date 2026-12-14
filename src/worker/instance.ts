import { HttpError, requireUser, type AppContext } from "./access";
import { newId } from "./accounts";
import { hashPassword, sha256 } from "./auth";
import type { Env } from "./env";

export type SignupPolicy = "invite_only" | "open";

export async function instanceState(env: Env) {
  const row = await env.DB.prepare("SELECT setup_completed_at, signup_policy FROM instance_settings WHERE id = 1")
    .first<{ setup_completed_at: number | null; signup_policy: SignupPolicy }>();
  if (!row) throw new Error("Instance settings were not initialized");
  return { setupRequired: row.setup_completed_at === null, signupPolicy: row.signup_policy };
}

const configured = (secret: string | undefined): secret is string => !!secret && secret.length >= 32 && secret.length <= 512;
export const setupConfigured = (env: Env) => configured(env.INSTANCE_SETUP_CODE);

async function prove(code: string, secret: string | undefined) {
  if (!configured(secret) || code.length > 512) throw new HttpError(403, "Invalid or unconfigured operator code");
  const [a, b] = await Promise.all([sha256(code), sha256(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  if (diff) throw new HttpError(403, "Invalid or unconfigured operator code");
  return a;
}

export async function claimInstance(env: Env, a: { code: string; name: string; email: string; password: string; workspaceName: string }) {
  if (!(await instanceState(env)).setupRequired) throw new HttpError(409, "This instance is already set up");
  await prove(a.code, env.INSTANCE_SETUP_CODE);
  const userId = newId("usr");
  const workspaceId = newId("ws");
  const passwordHash = await hashPassword(a.password);
  const now = Date.now();
  // Each write depends on the previous one. A losing batch whose user insert is skipped does nothing.
  const [claim] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, email, name, password_hash, created_at)
      SELECT ?, ?, ?, ?, ? FROM instance_settings WHERE id = 1 AND setup_completed_at IS NULL`)
      .bind(userId, a.email, a.name, passwordHash, now),
    env.DB.prepare("INSERT INTO instance_admins (user_id, granted_at) SELECT ?, ? WHERE changes() = 1").bind(userId, now),
    env.DB.prepare("INSERT INTO workspaces (id, name, created_at) SELECT ?, ?, ? WHERE changes() = 1").bind(workspaceId, a.workspaceName, now),
    env.DB.prepare("INSERT INTO members (workspace_id, user_id, role, created_at) SELECT ?, ?, 'owner', ? WHERE changes() = 1").bind(workspaceId, userId, now),
    env.DB.prepare("UPDATE instance_settings SET setup_completed_at = ?, signup_policy = 'invite_only' WHERE id = 1 AND changes() = 1").bind(now),
  ]);
  if (!claim.meta.changes) throw new HttpError(409, "This instance is already set up");
  return { userId, workspaceId };
}

export async function adoptAdmin(env: Env, email: string, code: string) {
  // Never turn the bootstrap secret into an admin recovery credential.
  const secret = env.INSTANCE_ADOPTION_CODE;
  if (secret && secret === env.INSTANCE_SETUP_CODE) throw new HttpError(403, "Use a separate adoption code");
  const hash = await prove(code, secret);
  const [grant] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO instance_admin_adoptions (code_hash, target_user_id, adopted_at)
      SELECT ?, u.id, ? FROM users u, instance_settings s
      WHERE u.email = ? AND s.id = 1 AND s.setup_completed_at IS NOT NULL
      ON CONFLICT(code_hash) DO NOTHING`).bind(hash, Date.now(), email),
    env.DB.prepare(`INSERT INTO instance_admins (user_id, granted_at)
      SELECT target_user_id, adopted_at FROM instance_admin_adoptions
      WHERE code_hash = ? AND changes() = 1 ON CONFLICT(user_id) DO NOTHING`).bind(hash),
  ]);
  if (!grant.meta.changes) throw new HttpError(409, "Setup is incomplete, the account does not exist, or this adoption code has already been used");
}

export async function isInstanceAdmin(env: Env, userId: string) {
  return !!(await env.DB.prepare("SELECT 1 FROM instance_admins WHERE user_id = ? AND user_id NOT IN (SELECT user_id FROM suspended_accounts)").bind(userId).first());
}

export async function requireInstanceAdmin(c: AppContext) {
  const u = requireUser(c);
  if (c.get("via") !== "session" || !(await isInstanceAdmin(c.env, u.id))) throw new HttpError(403, "An instance admin session is required");
  return u;
}

export async function saveSignupPolicy(env: Env, userId: string, policy: SignupPolicy) {
  // The audit row sees the previous value in the same transaction as the update.
  const allowed = "id = 1 AND setup_completed_at IS NOT NULL AND EXISTS (SELECT 1 FROM instance_admins WHERE user_id = ?)";
  const [, result] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO instance_policy_audit (id, actor_user_id, changed_at, old_policy, new_policy)
      SELECT ?, ?, ?, signup_policy, ? FROM instance_settings WHERE ${allowed}`).bind(newId("pol"), userId, Date.now(), policy, userId),
    env.DB.prepare(`UPDATE instance_settings SET signup_policy = ? WHERE ${allowed}`).bind(policy, userId),
  ]);
  if (!result.meta.changes) throw new HttpError(403, "An initialized instance and instance admin session are required");
}
