import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error The standalone operator script is plain Node.js.
import { recovery } from "../../scripts/recovery.mjs";

const env = { ARCHIVE_KEY: "1".repeat(64), ARCHIVE_KEY_ID: "drill", RECOVERY_TOKEN: "2".repeat(64), RECOVERY_URL: "https://drill.invalid" };
let dir: string;
beforeEach(async () => { dir = path.join(await mkdtemp(path.join(tmpdir(), "recovery-")), "archive"); });
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(path.dirname(dir), { recursive: true, force: true });
});

function fixture() {
  const operations: string[] = [];
  const data: Record<string, { columns: string[]; rows: (number | string)[][] }> = {
    bases: { columns: ["id"], rows: [["app1"]] },
    _files: { columns: ["key", "size"], rows: [["app1/att/photo", 3]] },
    t_1: { columns: ["id", "data"], rows: [[1, "confidential"]] },
  };
  let reads = 0;
  const config = { change: false };
  vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const { action, base } = JSON.parse(headers.get("x-recovery-command") ?? String(init.body));
    operations.push(action.op);
    if (action.op === "catalog") return Response.json({ names: base ? ["_files", "t_1"] : ["bases"] });
    if (headers.has("x-recovery-file")) {
      if (action.op === "read") return new Response(new Uint8Array([10, 0, 255]), { headers: { "x-recovery-size": "3", "x-recovery-type": "image/png" } });
      expect([...init.body as Uint8Array]).toEqual([10, 0, 255]);
    } else if (action.op === "read") {
      const name = action.name;
      if (name === "t_1" && ++reads > 1 && config.change) data.t_1.rows[0][1] = "changed";
      return Response.json({ part: { name, ...data[name] }, next: null });
    }
    return Response.json({});
  });
  return { operations, config };
}

it("keeps the archive encrypted and separates restore from job resumption", async () => {
  const { operations } = fixture();
  const backup = await recovery("backup", dir, env);
  expect((await readFile(path.join(dir, "3.bin"))).includes("confidential")).toBe(false);
  expect((await recovery("verify", dir, env)).digest).toBe(backup.digest);
  await recovery("restore", dir, env);
  expect(operations).toContain("begin");
  expect(operations.at(-1)).toBe("verified");
  expect(operations).not.toContain("arm");
  await recovery("promote", dir, env);
  expect(operations.slice(-2)).toEqual(["arm", "promote"]);
});

it("rejects corrupt parts and incorrect archive keys before contacting the target", async () => {
  const { operations } = fixture();
  await recovery("backup", dir, env);
  operations.length = 0;
  await expect(recovery("restore", dir, { ...env, ARCHIVE_KEY: "3".repeat(64) })).rejects.toThrow();
  await writeFile(path.join(dir, "3.bin"), "broken");
  await expect(recovery("restore", dir, env)).rejects.toThrow();
  expect(operations).toEqual([]);
});

it("never publishes a manifest if the second source pass differs", async () => {
  fixture().config.change = true;
  await expect(recovery("backup", dir, env)).rejects.toThrow(/mismatch/);
  await expect(readFile(path.join(dir, "manifest.bin"))).rejects.toMatchObject({ code: "ENOENT" });
});
