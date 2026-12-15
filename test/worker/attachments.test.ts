import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { attachments, deleteBaseFiles } from "../../src/worker/attachments";
import { storeAirtableFile } from "../../src/worker/airtable";
import { readImages } from "../../src/worker/ai/images";
import { HttpClient, ownerWithBase } from "./helpers";

it("rejects incomplete external configuration instead of switching buckets", () => {
  expect(() => attachments({ ...env, S3_ENDPOINT: "https://storage.example.org", S3_BUCKET: "" })).toThrow("Invalid S3 configuration");
});

it("authorizes file requests before resolving ranges or validators and cleans up the base", async () => {
  const { c, baseId } = await ownerWithBase("attachment-contract", "blank");
  const base = `/api/bases/${baseId}`;
  const files = attachments(env);
  try {
    const upload = await SELF.fetch(`https://app.test${base}/attachments?name=my%20file.txt`, {
      method: "POST", headers: { Cookie: c.cookie, "x-rf": "1", "content-type": "text/plain" }, body: "abcdefgh",
    });
    expect(upload.status).toBe(200);
    const { key, size } = await upload.json<{ key: string; size: number }>();
    expect(size).toBe(8);
    const path = `/api/files/${encodeURIComponent(key)}`;
    const get = (headers: Record<string, string> = {}) => c.req("GET", path, undefined, headers);
    const full = await get();
    expect(full.status).toBe(200);
    expect(full.json).toBe("abcdefgh");
    expect(full.headers.get("content-type")).toBe("text/plain");
    expect(full.headers.get("cache-control")).toBe("private, no-store");
    expect(full.headers.get("content-disposition")).toContain('attachment; filename="my file.txt"');
    const etag = full.headers.get("etag")!;
    const conditional = { "if-none-match": etag, range: "bytes=1-3" };
    expect((await new HttpClient().req("GET", path, undefined, conditional)).status).toBe(401);
    expect((await get(conditional)).status).toBe(304);
    expect((await get({ "if-modified-since": full.headers.get("last-modified")! })).status).toBe(304);
    expect((await get({ "if-match": '"other"' })).status).toBe(412);
    const partial = await get({ range: "bytes=1-3", "if-range": etag });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 1-3/8");
    expect(partial.json).toBe("bcd");
    expect((await get({ range: "bytes=-2" })).json).toBe("gh");
    expect((await get({ range: "bytes=2-", "if-range": '"old"' })).status).toBe(200);
    expect((await get({ range: "bytes=8-" })).status).toBe(416);
    expect((await c.req("DELETE", base)).status).toBe(200);
    expect(await files.head(key)).toBeNull();
  } finally {
    await deleteBaseFiles(files, baseId);
  }
}, 60_000);

it("streams multipart data, pages by prefix and reads imported images only inside their base", async () => {
  const files = attachments(env);
  const baseId = `contract-${crypto.randomUUID()}`;
  const other = `${baseId}2`;
  const key = `${baseId}/att/video.bin`;
  const size = 5 * 1024 * 1024 + 7;
  try {
    const data = new Uint8Array(size);
    data.set([1, 2, 3], size - 3);
    expect(await files.put(key, new Response(data).body!, "video/mp4")).toBe(size);
    const tail = await files.get(key, { offset: size - 3, length: 3 });
    expect(tail?.size).toBe(size);
    expect([...new Uint8Array(await new Response(tail!.body).arrayBuffer())]).toEqual([1, 2, 3]);
    const image = { type: "image/png", filename: "sample image.png" };
    const a = await storeAirtableFile(files, baseId, image, new Response("abc").body!);
    const b = await storeAirtableFile(files, other, image, new Response("def").body!);
    expect(a.size).toBe(3);
    expect(await readImages(files, baseId, [a, b])).toEqual([{ type: image.type, data: "YWJj" }]);
    const first = await files.list(`${baseId}/`, undefined, 1);
    expect(first.cursor).toBeTruthy();
    const second = await files.list(`${baseId}/`, first.cursor, 1);
    expect(second.cursor).toBeUndefined();
    expect([...first.keys, ...second.keys].sort()).toEqual([key, a.key].sort());
    await deleteBaseFiles(files, baseId);
    expect(await files.get(key)).toBeNull();
    expect(await files.head(a.key)).toBeNull();
    expect(await files.head(b.key)).not.toBeNull();
  } finally {
    await deleteBaseFiles(files, baseId);
    await deleteBaseFiles(files, other);
  }
}, 60_000);
