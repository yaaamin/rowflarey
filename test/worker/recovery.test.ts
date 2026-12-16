import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { exportControlPlane, restoreControlPlane, type RecoveryKeys } from "../../src/worker/recovery/control-plane";
import { encryptSecret } from "../../src/worker/secrets";

async function keys(): Promise<RecoveryKeys> {
  const archiveKey = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { keyId: "drill-1", archiveKey, secretKey: "separate mail key" };
}

const db = env.DB;
const first = (query: string) => db.prepare(query).first();

const clearFixtures = () => ["workspaces", "users", "instance_access_audit", "email_codes", "instance_settings"]
  .map(table => db.prepare(`DELETE FROM ${table}`));

// Tests share D1 within this file. Start each export with only a configured instance.
beforeEach(async () => {
  await db.batch([
    ...clearFixtures(),
    db.prepare("INSERT INTO instance_settings (id, setup_completed_at, signup_policy) VALUES (1, ?, 'open')").bind(Date.now()),
  ]);
});

it("round trips permissions and encrypted mail without restoring live grants or service credentials", async () => {
  const key = await keys();
  const secret = await encryptSecret(key.secretKey!, "private mail password");
  await db.batch([
    db.prepare("INSERT INTO users(id,email,name,created_at) VALUES ('u','user@example.com','User',1)"),
    db.prepare("INSERT INTO workspaces(id,name,created_at) VALUES ('w','Workspace',1)"),
    db.prepare("INSERT INTO members VALUES ('w','u','viewer',1)"),
    db.prepare("INSERT INTO bases VALUES ('b','w','Base','red',1)"),
    db.prepare("INSERT INTO restricted_bases VALUES ('b')"),
    db.prepare("INSERT INTO base_readers VALUES ('b','w','u')"),
    db.prepare("INSERT INTO suspended_accounts VALUES ('u',2)"),
    db.prepare("INSERT INTO workspace_mail VALUES ('w','smtp','user@example.com',NULL,'{}',?,'word',1)").bind(secret),
    db.prepare("INSERT INTO sessions VALUES ('s','u',5000)"),
    db.prepare("INSERT INTO strong_sessions VALUES ('s','oidc',1)"),
    db.prepare("INSERT INTO instance_access_audit(id,actor_id,target_id,action,reason,changed_at) VALUES ('a','u','u','grant','test',1)"),
    db.prepare("INSERT INTO workspace_grants VALUES ('s','w','a','owner',5000)"),
    db.prepare("INSERT INTO service_accounts VALUES ('svc','w','b','Service','read','credential','hash',5000,NULL)"),
  ]);
  const bytes = await exportControlPlane(db, key);
  expect(await first("SELECT token_hash FROM service_accounts")).toEqual({ token_hash: "hash" });
  await expect(restoreControlPlane(db, bytes, key)).rejects.toThrow();
  expect(await first("SELECT id FROM sessions")).toEqual({ id: "s" });

  // Simulate a second, freshly migrated D1 binding in this isolated workerd test.
  await db.batch(clearFixtures());
  await expect(restoreControlPlane(db, bytes, { ...key, secretKey: "wrong" })).rejects.toThrow();
  expect(await first("SELECT * FROM users")).toBeNull();
  const report = await restoreControlPlane(db, bytes, key);
  expect(report.counts).toMatchObject({ users: 1, bases: 1, instance_access_audit: 1 });
  expect(await first("SELECT role FROM members")).toEqual({ role: "viewer" });
  expect(await first("SELECT * FROM base_readers")).toEqual({ base_id: "b", workspace_id: "w", user_id: "u" });
  expect(await first("SELECT user_id FROM suspended_accounts")).toEqual({ user_id: "u" });
  expect(await first("SELECT secret_enc FROM workspace_mail")).toEqual({ secret_enc: secret });
  expect(await first("SELECT token_hash,revoked_at FROM service_accounts")).toEqual({ token_hash: null, revoked_at: report.capturedAt });
  for (const name of ["sessions", "strong_sessions", "workspace_grants"]) expect(await first(`SELECT * FROM ${name}`)).toBeNull();
});

it("rejects a wrong key, a mismatched key ID and corrupt ciphertext before writing", async () => {
  const key = await keys();
  const bytes = await exportControlPlane(db, key);
  await db.prepare("DELETE FROM instance_settings").run();
  await expect(restoreControlPlane(db, bytes, await keys())).rejects.toThrow();
  await expect(restoreControlPlane(db, bytes, { ...key, keyId: "other" })).rejects.toThrow(/manifest/);
  bytes[bytes.length - 1] ^= 1;
  await expect(restoreControlPlane(db, bytes, key)).rejects.toThrow();
  expect(await first("SELECT * FROM instance_settings")).toBeNull();
});

it("refuses a target containing only a leftover email code", async () => {
  const key = await keys();
  const bytes = await exportControlPlane(db, key);
  await db.prepare("DELETE FROM instance_settings").run();
  await db.prepare("INSERT INTO email_codes(id,email,code_hash,created_at,expires_at) VALUES ('c','user@example.com','hash',1,2)").run();
  await expect(restoreControlPlane(db, bytes, key)).rejects.toThrow();
  expect(await first("SELECT * FROM instance_settings")).toBeNull();
});
