import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS as never);
// General worker fixtures represent an already configured instance with public registration.
await env.DB.prepare("INSERT OR IGNORE INTO instance_settings (id, setup_completed_at, signup_policy) VALUES (1, ?, 'open')").bind(Date.now()).run();
