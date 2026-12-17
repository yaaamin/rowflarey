// Applies the D1 schema at runtime so a one-click deploy (which only runs `wrangler deploy`) works
// without a separate migration step. Statements are idempotent; applied versions are recorded.
import type { Env } from "./env";
import m0001 from "../../migrations/0001_init.sql";
import m0002 from "../../migrations/0002_mail.sql";
import m0003 from "../../migrations/0003_ai.sql";
import m0004 from "../../migrations/0004_hosting.sql";
import m0005 from "../../migrations/0005_email_codes.sql";
import m0006 from "../../migrations/0006_no_guests.sql";
import m0007 from "../../migrations/0007_instance.sql";
import m0008 from "../../migrations/0008_identity.sql";
import m0009 from "../../migrations/0009_capabilities.sql";
import m0010 from "../../migrations/0010_service_accounts.sql";

import m0011 from "../../migrations/0011_enterprise.sql";
import m0012 from "../../migrations/0012_notifications.sql";

import m0013 from "../../migrations/0013_automation_notifications.sql";
import m0014 from "../../migrations/0014_instance_auth.sql";
import m0015 from "../../migrations/0015_instance_storage.sql";
import m0016 from "../../migrations/0016_passkeys.sql";

const MIGRATIONS: [number, string][] = [[1, m0001], [2, m0002], [3, m0003], [4, m0004], [5, m0005], [6, m0006], [7, m0007], [8, m0008], [9, m0009], [10, m0010], [11, m0011], [12, m0012], [13, m0013], [14, m0014], [15, m0015], [16, m0016]];

let ready: Promise<void> | null = null;

export function ensureSchema(env: Env): Promise<void> {
  if (!ready) ready = apply(env).catch(e => {
    ready = null;
    throw e;
  });
  return ready;
}

export async function assertNotRestoring(env: Env) {
  if (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_rowflare_restore'").first()) {
    throw new Error("Restore has not been promoted");
  }
}

async function apply(env: Env) {
  await assertNotRestoring(env);
  await migrateDatabase(env);
  await initializeInstance(env);
}

/** Recovery targets need the schema without the first-run singleton. */
export async function migrateDatabase(env: Env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS _rowflare_schema (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)").run();
  const row = await env.DB.prepare("SELECT max(version) v FROM _rowflare_schema").first<{ v: number | null }>();
  const current = row?.v ?? 0;
  for (const [version, sql] of MIGRATIONS) {
    if (version <= current) continue;
    // External migrations may already have rebuilt the inbox. Never copy it twice.
    if (version === 13 && await env.DB.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name='delivery_id'").first()) {
      await env.DB.prepare("INSERT OR IGNORE INTO _rowflare_schema VALUES (?, ?)").bind(version, Date.now()).run();
      continue;
    }
    const statements = sql
      .split(/;\s*(?:\n|$)/)
      .map(s => s.replace(/^\s*--.*$/gm, "").trim())
      .filter(Boolean);
    try {
      await env.DB.batch([...statements.map(s => env.DB.prepare(s)), env.DB.prepare("INSERT OR IGNORE INTO _rowflare_schema (version, applied_at) VALUES (?, ?)").bind(version, Date.now())]);
    } catch (e) {
      // ALTER TABLE has no IF EXISTS: a database migrated another way (wrangler d1 migrations) already has the change.
      for (const st of statements) {
        try {
          await env.DB.prepare(st).run();
        } catch (err) {
          if (!/no such column|duplicate column/i.test(String(err))) throw e;
        }
      }
      await env.DB.prepare("INSERT OR IGNORE INTO _rowflare_schema (version, applied_at) VALUES (?, ?)").bind(version, Date.now()).run();
    }
  }
}

/** Capture legacy state once, including when the SQL migrations were applied externally. */
export async function initializeInstance(env: Env) {
  await env.DB.prepare(`INSERT INTO instance_settings (id, setup_completed_at, signup_policy)
    SELECT 1, CASE WHEN populated THEN ? ELSE NULL END, CASE WHEN populated THEN ? ELSE 'invite_only' END
    FROM (SELECT EXISTS (SELECT 1 FROM users) AS populated)
    WHERE NOT EXISTS (SELECT 1 FROM instance_settings WHERE id = 1)`)
    .bind(Date.now(), env.MODE === "cloud" || env.ALLOW_SIGNUP === "true" ? "open" : "invite_only").run();
}
