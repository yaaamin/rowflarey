import { z } from "zod";
import { roles } from "../../shared/permissions";
import { decryptSecret } from "../secrets";
import { seal, sha256, unseal, type RecoveryKeys } from "./crypto";
export type { RecoveryKeys } from "./crypto";

// Format 1, migrations 0001 through 0014. Keep parents before children. Never
// take SQL, table names or column names from the archive.
export const recoverySchema = 14;
export const columns = {
  instance_settings: "id,setup_completed_at,signup_policy",
  users: "id,email,name,password_hash,created_at,email_verified_at",
  workspaces: "id,name,created_at,trial_ends_at,stripe_customer_id,stripe_subscription_id,subscription_status",
  members: "workspace_id,user_id,role,created_at",
  bases: "id,workspace_id,name,color,created_at",
  workspace_mail: "workspace_id,provider,from_address,from_name,settings,secret_enc,last4,updated_at",
  mail_usage: "workspace_id,day,n",
  workspace_ai: "id,workspace_id,name,kind,base_url,model,secret_enc,last4,key_rejected_at,updated_at",
  ai_usage: "workspace_id,service_id,month,n",
  workspace_storage: "workspace_id,bytes,uploaded_since,counted_at",
  workspace_usage: "workspace_id,kind,month,n",
  instance_admins: "user_id,granted_at",
  instance_policy_audit: "id,actor_user_id,changed_at,old_policy,new_policy",
  instance_admin_adoptions: "code_hash,target_user_id,adopted_at",
  suspended_accounts: "user_id,suspended_at",
  instance_access_audit: "id,actor_id,target_id,workspace_id,action,prior_role,new_role,reason,changed_at,expires_at",
  restricted_bases: "base_id",
  base_readers: "base_id,workspace_id,user_id",
  service_accounts: "id,workspace_id,base_id,name,level,credential_id,token_hash,expires_at,revoked_at",
  service_events: "id,workspace_id,account_id,actor_id,action,base_id,level,expires_at,created_at",
  oidc_links: "issuer,subject,user_id",
  enterprise_policies: "base_id,revision,policy",
  enterprise_members: "base_id,workspace_id,user_id,group_id",
  enterprise_events: "id,actor_id,action,base_id,occurred_at",
  notification_settings: "user_id,email_mentions,updated_at",
  instance_auth: "id,revision,secret_enc",
  instance_auth_audit: "id,actor,changed_at,methods",
};
export const tables = Object.keys(columns) as (keyof typeof columns)[];
// Migration 15 is deployment-specific. Never point a restored instance at the source bucket.
// Migration 16 adds passkeys. Like sessions and tokens they are credentials and stay out of archives:
// after a restore, people sign in with their password or email code and add a new passkey.
export const installedSchema = 16;
export const excluded = ["instance_storage", "instance_auth_drafts", "sessions", "strong_sessions", "workspace_grants", "api_tokens", "strong_tokens", "token_policies",
  "email_tokens", "email_codes", "invites", "shares", "notifications", "passkeys", "webauthn_challenges", "passkey_confirmations"];
const limit = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const format = "rowflare:d1:1";
const cell = z.union([z.string(), z.int(), z.null()]);
const archive = z.strictObject({
  version: z.literal(1), schema: z.union([z.literal(12), z.literal(recoverySchema)]), capturedAt: z.int().positive(),
  keyId: z.string().min(1).max(128), checksum: z.string().length(64),
  sections: z.array(z.strictObject({ name: z.string(), count: z.int().nonnegative(), rows: z.array(z.array(cell)) })).max(tables.length),
});
type Sections = z.infer<typeof archive>["sections"];
function checksum(sections: Sections) {
  return sha256(encoder.encode(JSON.stringify(sections)));
}

export function projection(name: keyof typeof columns, capturedAt: number, restoring: boolean) {
  if (!Number.isSafeInteger(capturedAt)) throw new Error("Invalid capture time");
  if (restoring || name !== "service_accounts") return columns[name];
  return `id,workspace_id,base_id,name,level,credential_id,NULL AS token_hash,
    expires_at,coalesce(revoked_at,${capturedAt}) AS revoked_at`;
}

export function integrityChecks(db: D1Database, restoring: boolean) {
  const queries = [db.prepare("PRAGMA foreign_key_check")];
  queries.push(db.prepare(`SELECT 1 FROM (
    SELECT workspace_id,base_id FROM base_readers UNION ALL
    SELECT workspace_id,base_id FROM enterprise_members UNION ALL
    SELECT workspace_id,base_id FROM service_accounts
  ) grants JOIN bases b ON b.id=grants.base_id WHERE b.workspace_id<>grants.workspace_id LIMIT 1`));
  if (restoring) queries.push(db.prepare(`SELECT 1 WHERE ${occupied(excluded)}`));
  return queries;
}

async function snapshot(db: D1Database, capturedAt: number, restoring = false): Promise<Sections> {
  const queries = tables.map(name => db.prepare(`SELECT ${projection(name, capturedAt, restoring)} FROM ${name} ORDER BY rowid`));
  queries.push(...integrityChecks(db, restoring));
  const results = await db.batch<Record<string, string | number | null>>(queries);
  if (results.slice(tables.length).some(r => r.results.length)) throw new Error("Invalid D1 references or unexpected credentials");
  return tables.map((name, i) => {
    const fields = columns[name].split(",");
    const rows = results[i].results.map(row => fields.map(field => row[field]));
    return { name, count: rows.length, rows };
  });
}

async function checkSections(sections: Sections, secretKey?: string) {
  if (sections[0].count !== 1) throw new Error("Expected one instance settings row");
  for (const [i, name] of tables.entries()) {
    const section = sections[i];
    if (section.name !== name || section.count !== section.rows.length) throw new Error(`Invalid section: ${name}`);
    await checkRows(name, section.rows, secretKey);
  }
}

export async function checkRows(name: keyof typeof columns, rows: Sections[number]["rows"], secretKey?: string) {
  const fields = columns[name].split(",");
  for (const row of rows) {
    if (row.length !== fields.length) throw new Error(`Invalid row: ${name}`);
    if (name === "members" && !roles.some(role => role === row[fields.indexOf("role")])) throw new Error("Unknown membership role");
    if (name === "service_accounts" && (row[fields.indexOf("token_hash")] !== null || row[fields.indexOf("revoked_at")] === null)) {
      throw new Error("Active service credential in archive");
    }
    const encrypted = row[fields.indexOf("secret_enc")];
    if (encrypted != null) {
      if (!secretKey || typeof encrypted !== "string") throw new Error("Missing credential key or invalid credential");
      await decryptSecret(secretKey, encrypted);
    }
  }
}

/** Small, offline D1 captures only. This does not checkpoint bases or files. */
export async function exportControlPlane(db: D1Database, keys: RecoveryKeys) {
  const capturedAt = Date.now();
  const sections = await snapshot(db, capturedAt);
  const data = archive.parse({ version: 1, schema: recoverySchema, capturedAt, keyId: keys.keyId, checksum: await checksum(sections), sections });
  await checkSections(data.sections, keys.secretKey);
  const bytes = encoder.encode(JSON.stringify(data));
  if (bytes.length > limit) throw new Error("D1 archive exceeds 4 MiB");
  return seal(keys.archiveKey, format, bytes);
}

export function occupied(names: string[]) {
  return names.map(name => `EXISTS (SELECT 1 FROM ${name})`).join(" OR ");
}

/** Use a freshly migrated database before the application initializes it. */
export async function restoreControlPlane(db: D1Database, bytes: Uint8Array, keys: RecoveryKeys) {
  if (bytes.length <= 28 || bytes.length > limit + 28) throw new Error("Invalid D1 archive size");
  const plain = await unseal(keys.archiveKey, format, bytes);
  const data = archive.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)));
  if (data.keyId !== keys.keyId || await checksum(data.sections) !== data.checksum) throw new Error("D1 manifest mismatch");
  const legacy = data.schema === 12;
  if (data.sections.length !== tables.length - (legacy ? 2 : 0)) throw new Error("Invalid D1 section count");
  if (legacy) {
    for (const name of tables.slice(-2)) data.sections.push({ name, count: 0, rows: [] });
  }
  await checkSections(data.sections, keys.secretKey);

  // The singleton CHECK(id = 1) aborts the entire batch on a nonempty target.
  // Keep this check in the write transaction to avoid a check/insert race.
  const statements = [db.prepare(`INSERT INTO instance_settings(id,signup_policy)
    SELECT 0,'invite_only' WHERE ${occupied([...tables, ...excluded])}
    OR NOT EXISTS (SELECT 1 FROM role_upgrades WHERE version=1)`)];
  for (const [i, name] of tables.entries()) {
    const fields = columns[name];
    const placeholders = fields.split(",").map(() => "?").join(",");
    const insert = db.prepare(`INSERT INTO ${name} (${fields}) VALUES (${placeholders})`);
    for (const row of data.sections[i].rows) statements.push(insert.bind(...row));
  }
  await db.batch(statements);
  const restored = await snapshot(db, data.capturedAt, true);
  if (await checksum(restored) !== await checksum(data.sections)) throw new Error("D1 readback mismatch. Discard the target.");
  const { sections, ...manifest } = data;
  return { ...manifest, counts: Object.fromEntries(sections.map(s => [s.name, s.count])) };
}
