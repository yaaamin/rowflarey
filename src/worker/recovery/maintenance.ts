import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { attachments } from "../attachments";
import type { Env } from "../env";
import { assertNotRestoring, migrateDatabase } from "../schema";
import { excluded, occupied, tables } from "./control-plane";
import { databasePage, pageOperation } from "./pages";

const baseId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const command = z.object({
  id: z.uuid(), at: z.int().positive(), digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  base: baseId.optional(),
  action: z.union([pageOperation, z.object({ op: z.enum(["begin", "verified", "promote"]) })]),
});
const fileCommand = z.object({ base: baseId, key: z.string().max(1024), type: z.string().max(1024).optional(), size: z.int().nonnegative().optional() });
const headers = { "cache-control": "private, no-store" };
const json = (value: unknown) => Response.json(value, { headers });

async function begin(env: Env, id: string, at: number, digest: string) {
  const db = env.DB;
  await assertNotRestoring(env);
  for (const table of ["users", "instance_settings", "bases"]) {
    const exists = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
    if (exists && await db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).first()) throw new Error("Initialized target");
  }
  await migrateDatabase(env);
  // A persistent interlock survives restarts, even if maintenance mode is
  // removed by mistake. Only the separate promotion step removes the table.
  await db.batch([
    db.prepare("CREATE TABLE _rowflare_restore (id TEXT PRIMARY KEY, at INTEGER NOT NULL, digest TEXT NOT NULL, verified INTEGER NOT NULL)"),
    db.prepare("INSERT INTO _rowflare_restore VALUES (?, ?, ?, 0)").bind(id, at, digest),
    db.prepare(`INSERT INTO instance_settings(id,signup_policy) SELECT 0,'invite_only' WHERE ${occupied([...tables, ...excluded])}`),
  ]);
}

async function transfer(env: Env, req: Request, base: string, writing: boolean) {
  const file = fileCommand.parse(JSON.parse(decodeURIComponent(req.headers.get("x-recovery-file")!)));
  if (file.base !== base || !file.key.startsWith(`${base}/`) || file.key.split("/").some(p => !p || p === "." || p === "..")) throw new Error("File scope");
  const store = attachments(env);
  if (writing) {
    if (file.size === undefined || file.type === undefined || await store.head(file.key)) throw new Error("Invalid upload");
    const body = req.body ?? new Response(new Uint8Array()).body!;
    if (await store.put(file.key, body, file.type) !== file.size) throw new Error("Incomplete file");
    return json({});
  }
  const result = await store.get(file.key);
  if (!result) throw new Error("File not found");
  return new Response(result.body, { headers: { ...headers, "content-type": "application/octet-stream", "x-recovery-type": encodeURIComponent(result.type), "x-recovery-size": String(result.size) } });
}

/** Replaces the entire application in a dedicated maintenance deployment. */
export async function maintenance(req: Request, env: Env): Promise<Response> {
  const token = env.RECOVERY_TOKEN;
  const restoring = env.RECOVERY_MODE === "restore";
  const auth = req.headers.get("authorization") ?? "";
  const encoder = new TextEncoder();
  if ((!restoring && env.RECOVERY_MODE !== "backup") || req.method !== "POST" || new URL(req.url).pathname !== "/api/_recovery" ||
    !token || !/^[a-f0-9]{64}$/.test(token) || !/^Bearer [a-f0-9]{64}$/.test(auth) ||
    !timingSafeEqual(encoder.encode(auth), encoder.encode(`Bearer ${token}`))) {
    return new Response("Maintenance", { status: 503, headers });
  }
  try {
    const raw = req.headers.get("x-recovery-command");
    const { id, at, digest, base, action } = command.parse(raw ? JSON.parse(raw) : await req.json());
    const db = env.DB;
    if (action.op === "begin" && restoring && digest) {
      await begin(env, id, at, digest);
      return json({});
    }
    const writing = action.op === "write" || action.op === "fresh";
    if (restoring) {
      const marker = await db.prepare("SELECT verified FROM _rowflare_restore WHERE id=? AND at=? AND digest=?").bind(id, at, digest ?? "").first<{ verified: number }>();
      if (!marker || (writing && marker.verified)) throw new Error("Wrong restore or already verified");
      if (action.op === "verified") {
        await databasePage(env, { op: "catalog" }, at);
        await db.prepare("UPDATE _rowflare_restore SET verified=1 WHERE id=?").bind(id).run();
        return json({});
      }
      if (action.op === "promote" || action.op === "arm") {
        if (!marker.verified || env.RECOVERY_PROMOTE !== id) throw new Error("Promotion not authorized");
        if (action.op === "promote") {
          await db.prepare("DROP TABLE _rowflare_restore").run();
          return json({});
        }
      }
    } else {
      if (writing || action.op === "arm") throw new Error("Read only");
      await assertNotRestoring(env);
    }
    if (action.op === "begin" || action.op === "promote" || action.op === "verified") throw new Error("Invalid action");
    const page = pageOperation.parse(action);
    if (!base) return json(await databasePage(env, page, at));
    if (!await db.prepare("SELECT 1 FROM bases WHERE id=?").bind(base).first()) throw new Error("Unknown base");
    if (raw && req.headers.has("x-recovery-file")) {
      if (page.op !== "read" && page.op !== "fresh") throw new Error("Invalid transfer");
      return await transfer(env, req, base, writing);
    }
    if (page.op === "fresh") {
      const found = await attachments(env).list(`${base}/`, undefined, 1);
      if (found.keys.length || found.cursor) throw new Error("Nonempty attachment prefix");
    }
    const stub = env.BASE.get(env.BASE.idFromName(base));
    return json(await stub.recoveryPage(base, page, at));
  } catch {
    // SQL errors can contain values from the archive. Never echo or log them.
    return new Response("Recovery request rejected", { status: 409, headers });
  }
}
