// Accounts and their first workspace, shared by every way of signing in (password, email code, a hosting's own sign-in).
import type { Env } from "./env";
import { HttpError, workspaceMembers } from "./access";
import { createSession, hashPassword, randomToken, sessionCookie, type SessionMethod } from "./auth";
import { hosting } from "./hosting";

export const newId = (prefix: string) => prefix + randomToken(12).replace(/[-_]/g, "x");

export const normalEmail = (email: string) => email.trim().toLowerCase();

const openSignup = "EXISTS (SELECT 1 FROM instance_settings WHERE id = 1 AND setup_completed_at IS NOT NULL AND signup_policy = 'open')";
const liveInvite = "id = ? AND expires_at > unixepoch('subsec') * 1000";

export async function createWorkspace(env: Env, userId: string, name: string): Promise<string> {
  const wsId = newId("ws");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").bind(wsId, name, Date.now()),
    env.DB.prepare("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(wsId, userId, Date.now()),
  ]);
  await hosting().onWorkspaceCreated?.(env, wsId, userId);
  return wsId;
}

/** Pushes the member list into each base so user fields can show names. */
export async function syncMembers(env: Env, wsId: string, invalidateUserId?: string) {
  const members = await workspaceMembers(env, wsId);
  const { results } = await env.DB.prepare("SELECT id FROM bases WHERE workspace_id = ?").bind(wsId).all<{ id: string }>();
  await Promise.all(results.map(b => env.BASE.get(env.BASE.idFromName(b.id)).setMembers(members, invalidateUserId)));
}

/** Refuses an invite that does not exist or has expired, before anything is written. */
export async function checkInvite(env: Env, inviteId: string): Promise<void> {
  if (!(await env.DB.prepare(`SELECT 1 FROM invites WHERE ${liveInvite}`).bind(inviteId).first())) throw badInvite();
}

export async function acceptInvite(env: Env, inviteId: string, userId: string): Promise<string> {
  const member = await env.DB.prepare(`INSERT INTO members (workspace_id, user_id, role, created_at)
    SELECT workspace_id, ?, role, ? FROM invites WHERE ${liveInvite}
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = members.role RETURNING workspace_id`)
    .bind(userId, Date.now(), inviteId).first<{ workspace_id: string }>();
  if (!member) throw badInvite();
  await syncMembers(env, member.workspace_id);
  return member.workspace_id;
}

const badInvite = () => new HttpError(400, "This invite link is invalid or expired");
const closedSignup = () => new HttpError(403, "Sign up is invite-only on this instance");
class DuplicateAccount extends HttpError {
  constructor() { super(400, "An account with this email already exists"); }
}

/** Atomically admits a new account with its membership, or writes nothing. */
export async function createAccount(env: Env, a: { email: string; name?: string; password?: string; verified: boolean; invite?: string }): Promise<string> {
  if (a.invite) await checkInvite(env, a.invite);
  else if (!(await env.DB.prepare(`SELECT 1 WHERE ${openSignup}`).first())) throw closedSignup();
  const userId = newId("usr");
  const wsId = newId("ws");
  const name = a.name?.trim() || a.email.split("@")[0];
  const passwordHash = a.password === undefined ? null : await hashPassword(a.password);
  const now = Date.now();
  const gate = a.invite ? `EXISTS (SELECT 1 FROM invites WHERE ${liveInvite})
    AND EXISTS (SELECT 1 FROM instance_settings WHERE id = 1 AND setup_completed_at IS NOT NULL)` : openSignup;
  const args = [userId, a.email, name, passwordHash, a.verified ? now : null, now];
  if (a.invite) args.push(a.invite);
  const insert = env.DB.prepare(`INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE ${gate} ON CONFLICT(email) DO NOTHING`).bind(...args);
  // Each write depends on the previous write in the same transaction. In particular, don't
  // recheck the invite clock between creating a user and adding their membership.
  const [created, membership] = await env.DB.batch<{ workspace_id: string }>(a.invite ? [
    insert,
    env.DB.prepare(`INSERT INTO members (workspace_id, user_id, role, created_at)
      SELECT workspace_id, ?, role, ? FROM invites WHERE id = ? AND changes() = 1 RETURNING workspace_id`).bind(userId, now, a.invite),
  ] : [
    insert,
    env.DB.prepare("INSERT INTO workspaces (id, name, created_at) SELECT ?, ?, ? WHERE changes() = 1").bind(wsId, `${name}'s workspace`, now),
    env.DB.prepare("INSERT INTO members (workspace_id, user_id, role, created_at) SELECT ?, ?, 'owner', ? WHERE changes() = 1").bind(wsId, userId, now),
  ]);
  if (!created.meta.changes) {
    if (await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(a.email).first()) throw new DuplicateAccount();
    throw a.invite ? badInvite() : closedSignup();
  }
  // Propagate changes only after commit; a notification failure cannot undo registration.
  try {
    if (a.invite) await syncMembers(env, membership.results[0]!.workspace_id);
    else await hosting().onWorkspaceCreated?.(env, wsId, userId);
  } catch {
    console.error("account workspace notification failed");
  }
  return userId;
}

/** Do not link a proven address to an unverified password chosen by someone else. */
export async function requireVerifiedPasswordOwner(env: Env, userId: string) {
  if (env.instanceAuth && await env.DB.prepare(`SELECT 1 FROM users WHERE id=? AND password_hash IS NOT NULL
    AND email_verified_at IS NULL`).bind(userId).first()) {
    throw new HttpError(403, "Verify your password account or reset its password before using another sign-in method.");
  }
}

/** Signs in the owner of an email that was just proven (a code, or a sign-in provider), creating the account when sign-up allows it. */
export async function signInProvenEmail(env: Env, a: { email: string; name?: string; invite?: string }): Promise<{ userId: string; created: boolean }> {
  const email = normalEmail(a.email);
  const lookup = () => env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
  let row = await lookup();
  if (!row) {
    try {
      return { userId: await createAccount(env, { email, name: a.name, verified: true, invite: a.invite }), created: true };
    } catch (err) {
      // The account could have been created by a concurrent sign-in or signup.
      row = await lookup();
      if (!row || !(err instanceof DuplicateAccount || err instanceof HttpError && err.status === 403)) throw err;
    }
  }
  if (await env.DB.prepare("SELECT 1 FROM suspended_accounts WHERE user_id = ?").bind(row.id).first()) throw new HttpError(403, "Account suspended");
  await requireVerifiedPasswordOwner(env, row.id);
  if (a.invite) await acceptInvite(env, a.invite, row.id);
  await env.DB.prepare("UPDATE users SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?").bind(Date.now(), row.id).run();
  return { userId: row.id, created: false };
}

/** A new session for the user, as the Set-Cookie value. */
export async function sessionHeader(env: Env, userId: string, secure: boolean, method?: SessionMethod): Promise<string> {
  const s = await createSession(env, userId, method);
  return sessionCookie(s.token, s.expires, secure);
}
