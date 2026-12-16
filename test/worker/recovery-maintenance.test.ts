import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import { maintenance } from "../../src/worker/recovery/maintenance";
import { objectPage } from "../../src/worker/recovery/pages";
import { section } from "../../src/worker/recovery/base";
import { assertNotRestoring } from "../../src/worker/schema";

const id = crypto.randomUUID();
const token = "1".repeat(64);
const at = 1_800_000_000_000;
const digest = "a".repeat(64);
const setup = { ...env, RECOVERY_MODE: "restore", RECOVERY_TOKEN: token };
function send(action: object, config = setup, auth = token) {
  return maintenance(new Request("https://test.invalid/api/_recovery", {
    method: "POST", headers: { authorization: `Bearer ${auth}` }, body: JSON.stringify({ id, at, digest, action }),
  }), config);
}

it("denies ordinary requests, invalid credentials and backup-side mutations", async () => {
  expect((await maintenance(new Request("https://test.invalid/api/config"), setup)).status).toBe(503);
  expect((await send({ op: "catalog" }, setup, "2".repeat(64))).status).toBe(503);
  expect((await send({ op: "begin" }, { ...setup, RECOVERY_MODE: "backup" })).status).toBe(409);
  expect((await send({ op: "begin" })).status).toBe(409);
  await assertNotRestoring(env);
});

it("keeps a durable restore interlock until verification and separate approval", async () => {
  const source = { ...setup, RECOVERY_MODE: "backup" };
  const result = await send({ op: "read", name: "instance_settings" }, source);
  const { part } = await result.json<{ part: unknown }>();
  await env.DB.prepare("DELETE FROM instance_settings").run();
  expect((await send({ op: "begin" })).status).toBe(200);
  await expect(assertNotRestoring(env)).rejects.toThrow(/promoted/);
  expect((await send({ op: "verified" })).status).toBe(409);
  expect((await send({ op: "write", part, first: true })).status).toBe(200);
  expect((await send({ op: "catalog" })).status).toBe(200);
  const approved = { ...setup, RECOVERY_PROMOTE: id };
  expect((await send({ op: "promote" }, approved)).status).toBe(409);
  expect((await send({ op: "verified" })).status).toBe(200);
  expect((await send({ op: "promote" })).status).toBe(409);
  expect((await send({ op: "promote" }, approved)).status).toBe(200);
  await assertNotRestoring(env);
});

it("pages a base beyond the fixture limit and restores into a fresh object", async () => {
  const base = "large-drill";
  const pages = await runInDurableObject(env.BASE.get(env.BASE.idFromName(base)), async (instance: BaseDO) => {
    const s = instance.store;
    s.init(base);
    s.createTable(undefined, { name: "Items", emptyRows: 0 });
    const data = JSON.stringify({ text: "x".repeat(128 * 1024) });
    for (let i = 1; i <= 35; i++) s.sql.exec("INSERT INTO t_1(id,ord,data,created_at,updated_at) VALUES (?,?,?,1,1)", i * 2, String(i), data);
    const catalog = await objectPage(s, base, { op: "catalog" }, at, false);
    if (!("names" in catalog) || !catalog.names) throw new Error("Missing catalog");
    const output = [];
    for (const name of catalog.names) {
      let after: (string | number)[] | undefined;
      do {
        const result = await objectPage(s, base, { op: "read", name, after }, at, false);
        if (!("part" in result)) throw new Error("Missing page");
        output.push({ part: section.parse(result.part), first: !after });
        after = result.next ?? undefined;
      } while (after);
    }
    return output;
  });
  expect(pages.filter(p => p.part.name === "t_1").length).toBeGreaterThan(1);
  await runInDurableObject(env.BASE.get(env.BASE.idFromName("paged-target")), async (instance: BaseDO) => {
    const s = instance.store;
    await objectPage(s, base, { op: "fresh" }, at, true);
    for (const page of pages) await objectPage(s, base, { op: "write", ...page }, at, true);
    await objectPage(s, base, { op: "catalog" }, at, true);
    expect(s.one("SELECT count(*) n,max(id) last FROM t_1")).toEqual({ n: 35, last: 70 });
    expect(await s.storage.getAlarm()).toBeNull();
  });
});
