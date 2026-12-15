import { z } from "zod";
import type { AttachmentStore, FileInfo } from "../attachments";
import { seal, sha256, unseal, type RecoveryKeys } from "./crypto";

const chunkSize = 2 * 1024 * 1024;
const manifestLimit = 4 * 1024 * 1024;
const format = "rowflare:files:1";
const entry = z.strictObject({
  key: z.string().min(1), type: z.string().max(1024), size: z.int().nonnegative(),
  chunks: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
});
const manifest = z.strictObject({
  version: z.literal(1), id: z.uuid(), keyId: z.string().min(1).max(128),
  baseId: z.string().regex(/^[A-Za-z0-9_-]+$/), files: z.array(entry),
});
type Entry = z.infer<typeof entry>;
type Manifest = z.infer<typeof manifest>;
export interface FileInventory {
  baseId: string;
  sizes: ReadonlyMap<string, number | null>;
}

function inventory({ baseId, sizes }: FileInventory) {
  if (!/^[A-Za-z0-9_-]+$/.test(baseId)) throw new Error("Invalid base ID");
  const keys = [...sizes.keys()].sort();
  for (const key of keys) {
    if (!key.startsWith(`${baseId}/`) || key.split("/").some(p => !p || p === "." || p === "..")) throw new Error("Invalid recovery file key");
  }
  return keys;
}

function path(id: string, file: number, chunk: number) {
  return `recovery/${id}/${file}/${chunk}`;
}

function sameFile(a: FileInfo, b: FileInfo | null) {
  return b && a.size === b.size && a.type === b.type && a.etag === b.etag && a.modified === b.modified;
}

async function read(store: AttachmentStore, key: string, length: number, range?: { offset: number; info: FileInfo }) {
  const file = await store.get(key, range && { offset: range.offset, length });
  if (!file) throw new Error("Missing recovery file");
  if (range ? !sameFile(range.info, file) : file.size !== length) {
    await file.body.cancel();
    throw new Error("Recovery file changed");
  }
  const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
  if (bytes.length !== length) throw new Error("Recovery file length mismatch");
  return bytes;
}

/** The caller must pause uploads and cleanup, and keep the archive bucket separate. */
export async function exportFiles(source: AttachmentStore, archive: AttachmentStore, expected: FileInventory, keys: RecoveryKeys) {
  const names = inventory(expected);
  const id = crypto.randomUUID();
  const files: Entry[] = [];
  const versions: FileInfo[] = [];
  for (const [index, key] of names.entries()) {
    const info = await source.head(key);
    const known = expected.sizes.get(key);
    if (!info || (known !== null && known !== info.size)) throw new Error("Missing or mismatched source file");
    versions.push(info);
    const chunks: string[] = [];
    for (let offset = 0; offset < info.size; offset += chunkSize) {
      const bytes = await read(source, key, Math.min(chunkSize, info.size - offset), { offset, info });
      const name = path(id, index, chunks.length);
      const sealed = await seal(keys.archiveKey, `${format}:${name}`, bytes);
      const written = await archive.put(name, new Response(sealed).body!, "application/octet-stream");
      if (written !== sealed.length) throw new Error("Incomplete archive write");
      chunks.push(await sha256(bytes));
    }
    files.push({ key, type: info.type, size: info.size, chunks });
  }
  for (const [i, key] of names.entries()) {
    if (!sameFile(versions[i], await source.head(key))) throw new Error("Source file changed during capture");
  }
  const data = manifest.parse({ version: 1, id, keyId: keys.keyId, baseId: expected.baseId, files });
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  if (bytes.length > manifestLimit) throw new Error("File manifest exceeds 4 MiB");
  return seal(keys.archiveKey, format, bytes);
}

async function* decryptChunks(archive: AttachmentStore, data: Manifest, index: number, key: CryptoKey) {
  const file = data.files[index];
  for (const [i, hash] of file.chunks.entries()) {
    const name = path(data.id, index, i);
    const length = Math.min(chunkSize, file.size - i * chunkSize);
    const sealed = await read(archive, name, length + 28);
    const bytes = await unseal(key, `${format}:${name}`, sealed);
    if (await sha256(bytes) !== hash) throw new Error("Archive chunk checksum mismatch");
    yield bytes;
  }
}

async function writeFile(target: AttachmentStore, file: Entry, chunks: AsyncIterable<Uint8Array<ArrayBuffer>>) {
  // R2 requires a stream with a known length. S3 can consume the same stream.
  if (!file.size) return target.put(file.key, new Response(new Uint8Array()).body!, file.type);
  const stream = new FixedLengthStream(file.size);
  const writer = stream.writable.getWriter();
  const pump = async () => {
    try {
      for await (const chunk of chunks) await writer.write(chunk);
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => undefined);
      throw error;
    }
  };
  const [written] = await Promise.all([target.put(file.key, stream.readable, file.type), pump()]);
  return written;
}

/** The target must have exclusive ownership of an empty base prefix. */
export async function restoreFiles(archive: AttachmentStore, target: AttachmentStore, expected: FileInventory, bytes: Uint8Array, keys: RecoveryKeys) {
  if (bytes.length <= 28 || bytes.length > manifestLimit + 28) throw new Error("Invalid file manifest size");
  const plain = await unseal(keys.archiveKey, format, bytes);
  const data = manifest.parse(JSON.parse(new TextDecoder().decode(plain)));
  const names = inventory(expected);
  if (data.keyId !== keys.keyId || data.baseId !== expected.baseId || data.files.length !== names.length) throw new Error("File manifest mismatch");
  for (const [i, file] of data.files.entries()) {
    const size = expected.sizes.get(file.key);
    if (file.key !== names[i] || (size !== null && size !== file.size) || file.chunks.length !== Math.ceil(file.size / chunkSize)) {
      throw new Error("File inventory mismatch");
    }
  }
  const existing = await target.list(`${data.baseId}/`, undefined, 1);
  if (existing.keys.length || existing.cursor) throw new Error("Recovery target prefix is not empty");
  // Check all ciphertext before the first write. Authenticate again while streaming
  // so a change between preflight and restore cannot substitute another chunk.
  const chunks = (i: number) => decryptChunks(archive, data, i, keys.archiveKey);
  for (const i of data.files.keys()) {
    for await (const _ of chunks(i)) { /* verify only */ }
  }
  let total = 0;
  for (const [i, file] of data.files.entries()) {
    const written = await writeFile(target, file, chunks(i));
    const info = await target.head(file.key);
    if (!info || written !== file.size || info.size !== file.size || info.type !== file.type) throw new Error("File restore metadata mismatch");
    for (const [j, hash] of file.chunks.entries()) {
      const offset = j * chunkSize;
      const part = await read(target, file.key, Math.min(chunkSize, file.size - offset), { offset, info });
      if (await sha256(part) !== hash) throw new Error("File restore checksum mismatch");
    }
    total += written;
  }
  return { id: data.id, files: data.files.length, bytes: total };
}
