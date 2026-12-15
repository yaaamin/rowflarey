import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import { attachments, deleteBaseFiles, type AttachmentStore } from "../../src/worker/attachments";
import { exportFiles, restoreFiles } from "../../src/worker/recovery/files";

async function fixture() {
  const archiveKey = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt", "decrypt"]);
  const baseId = `app${crypto.randomUUID()}`;
  const files = attachments(env);
  const keys = { keyId: "drill", archiveKey };
  return { baseId, files, keys, key: `${baseId}/att/example.bin` };
}

it("includes legacy live files, retained deletions and tracked uploads without running cleanup", async () => {
  const { baseId } = await fixture();
  const stub = env.BASE.get(env.BASE.idFromName(baseId));
  await runInDurableObject(stub, (instance: BaseDO) => {
    const s = instance.store;
    s.init(baseId);
    const actor = { userId: "u", name: "User" };
    const { tableId } = s.createTable(actor, { name: "Files", fields: [{ name: "Name", type: "text" }, { name: "Attachment", type: "attachment" }] });
    const field = s.fieldsOf(tableId)[1].id;
    const add = (name: string) => s.createRows(actor, tableId, [{ cells: { [field]: [
      { id: name, key: `${baseId}/${name}/photo`, name: "photo", size: 5, type: "image/png" },
    ] } }]).changes[0].rows[0].id;
    add("live");
    s.deleteRows(actor, tableId, [add("deleted")]);
    const now = Date.now();
    s.noteFile(`${baseId}/upload/photo`, 7, now);
    expect(s.recoveryFiles(now)).toEqual(new Map([
      [`${baseId}/live/photo`, null], [`${baseId}/deleted/photo`, null], [`${baseId}/upload/photo`, 7],
    ]));
    expect(s.recoveryFiles(now + 31 * 86400000).size).toBe(2);
    expect(s.recoveryFiles(now).size).toBe(3);
    expect(s.one("SELECT unref_since FROM _files")).toEqual({ unref_since: null });
  });
});

it("restores an empty file and multiple encrypted chunks without touching another base", async () => {
  const { baseId, key, keys, files } = await fixture();
  const empty = `${baseId}/att/empty`;
  const other = `${baseId}2/att/file`;
  const source = new Uint8Array(2 * 1024 * 1024 + 3);
  source.set([7, 8, 9], source.length - 3);
  await files.put(key, new Response(source).body!, "image/png");
  await files.put(empty, new Response(new Uint8Array()).body!, "text/plain");
  await files.put(other, new Response("other").body!, "text/plain");
  const inventory = { baseId, sizes: new Map([[key, source.length], [empty, null]]) };
  // Simulate separate buckets with disjoint prefixes in this isolated R2 fixture.
  const manifest = await exportFiles(files, files, inventory, keys);
  await expect(restoreFiles(files, files, inventory, manifest, keys)).rejects.toThrow(/not empty/);
  await deleteBaseFiles(files, baseId);
  const report = await restoreFiles(files, files, inventory, manifest, keys);
  expect(report).toMatchObject({ files: 2, bytes: source.length });
  expect(await files.head(empty)).toMatchObject({ size: 0, type: "text/plain" });
  expect(await files.head(key)).toMatchObject({ size: source.length, type: "image/png" });
  const tail = await files.get(key, { offset: source.length - 3, length: 3 });
  expect([...new Uint8Array(await new Response(tail!.body).arrayBuffer())]).toEqual([7, 8, 9]);
  expect(await files.head(other)).toMatchObject({ size: 5 });
});

it("rejects foreign keys, missing objects, wrong sizes and source changes", async () => {
  const { baseId, key, keys, files } = await fixture();
  for (const invalid of [`other/att/a`, `${baseId}/../a`, `${baseId}//a`]) {
    await expect(exportFiles(files, files, { baseId, sizes: new Map([[invalid, 3]]) }, keys)).rejects.toThrow(/key/);
  }
  const inventory = { baseId, sizes: new Map([[key, 3]]) };
  await expect(exportFiles(files, files, inventory, keys)).rejects.toThrow(/source file/);
  await files.put(key, new Response("wrong").body!, "text/plain");
  await expect(exportFiles(files, files, inventory, keys)).rejects.toThrow(/source file/);
  await files.put(key, new Response("abc").body!, "text/plain");
  let calls = 0;
  const changing: AttachmentStore = { ...files, async head(name) {
    const info = await files.head(name);
    return info && ++calls > 1 ? { ...info, etag: "changed" } : info;
  } };
  await expect(exportFiles(changing, files, inventory, keys)).rejects.toThrow(/changed/);
});

it("checks the complete inventory and authenticates the last chunk before writing the first file", async () => {
  const { baseId, key, keys, files } = await fixture();
  const sizes = new Map([[key, 3], [`${key}2`, 3]]);
  for (const name of sizes.keys()) await files.put(name, new Response("abc").body!, "text/plain");
  const manifest = await exportFiles(files, files, { baseId, sizes }, keys);
  await deleteBaseFiles(files, baseId);
  await expect(restoreFiles(files, files, { baseId, sizes: new Map() }, manifest, keys)).rejects.toThrow(/manifest/);
  const broken: AttachmentStore = { ...files, async get(name, range) {
    const file = await files.get(name, range);
    if (!file || !name.endsWith("/1/0")) return file;
    const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
    bytes[0] ^= 1;
    return { ...file, body: new Response(bytes).body! };
  } };
  await expect(restoreFiles(broken, files, { baseId, sizes }, manifest, keys)).rejects.toThrow();
  expect((await files.list(`${baseId}/`)).keys).toEqual([]);
});
