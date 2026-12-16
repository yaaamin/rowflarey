import type { Env } from "./env";
import { deploymentS3, savedStorage, s3Store } from "./s3";

export interface FileInfo {
  size: number;
  etag: string;
  modified: number;
  type: string;
}

export interface AttachmentStore {
  put(key: string, body: ReadableStream<Uint8Array>, type: string): Promise<number>;
  head(key: string): Promise<FileInfo | null>;
  get(key: string, range?: { offset: number; length: number }): Promise<(FileInfo & { body: ReadableStream<Uint8Array> }) | null>;
  list(prefix: string, cursor?: string, limit?: number): Promise<{ keys: string[]; cursor?: string }>;
  delete(keys: string[]): Promise<void>;
}

export function fileName(name: string) {
  const safe = name.replace(/[^\w.\- ]+/g, "_");
  return !safe || safe === "." || safe === ".." ? "file" : safe;
}

function info(obj: R2Object): FileInfo {
  return { size: obj.size, etag: obj.httpEtag, modified: obj.uploaded.getTime(), type: obj.httpMetadata?.contentType ?? "application/octet-stream" };
}

export function attachments(env: Env): AttachmentStore {
  if (deploymentS3(env)) return s3Store(env);
  // Resolve once per operation so a concurrent switch cannot split a multi-step upload or cleanup.
  let current: Promise<AttachmentStore> | undefined;
  const store = () => current ??= savedStorage(env).then(({ settings }) =>
    settings ? s3Store({ ...env, ...settings }) : r2Store(env.FILES));
  return {
    put: async (...args) => (await store()).put(...args),
    head: async key => (await store()).head(key),
    get: async (...args) => (await store()).get(...args),
    list: async (...args) => (await store()).list(...args),
    delete: async keys => (await store()).delete(keys),
  };
}

function r2Store(bucket: R2Bucket): AttachmentStore {
  return {
    async put(key, body, contentType) {
      return (await bucket.put(key, body, { httpMetadata: { contentType } })).size;
    },
    async head(key) {
      const obj = await bucket.head(key);
      return obj && info(obj);
    },
    async get(key, range) {
      const obj = await bucket.get(key, { range });
      return obj && { ...info(obj), body: obj.body };
    },
    async list(prefix, cursor, limit) {
      const page = await bucket.list({ prefix, cursor, limit });
      return { keys: page.objects.map(o => o.key), cursor: page.truncated ? page.cursor : undefined };
    },
    delete: keys => bucket.delete(keys),
  };
}

export async function deleteBaseFiles(store: AttachmentStore, baseId: string) {
  const prefix = baseId + "/";
  let cursor: string | undefined;
  do {
    const page = await store.list(prefix, cursor);
    if (page.keys.some(key => !key.startsWith(prefix))) throw new Error("Unexpected attachment prefix");
    if (page.keys.length) await store.delete(page.keys);
    cursor = page.cursor;
  } while (cursor);
}

function precondition(headers: Headers, file: FileInfo) {
  const matches = (value: string, weak: boolean) => value.split(",").some(part => {
    const tag = part.trim();
    return tag === "*" || (weak ? tag.replace(/^W\//, "") : tag) === file.etag;
  });
  const modified = Math.floor(file.modified / 1000) * 1000;
  const match = headers.get("if-match");
  const none = headers.get("if-none-match");
  if (match ? !matches(match, false) : modified > Date.parse(headers.get("if-unmodified-since") ?? "")) return 412;
  if (none ? matches(none, true) : modified <= Date.parse(headers.get("if-modified-since") ?? "")) return 304;
}

// Ignore malformed and multipart ranges. Return null for an unsatisfiable single range.
function byteRange(headers: Headers, file: FileInfo) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(headers.get("range") ?? "");
  if (!match || (!match[1] && !match[2])) return;
  const validator = headers.get("if-range");
  if (validator && validator !== file.etag && Date.parse(validator) !== Math.floor(file.modified / 1000) * 1000) return;
  const offset = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), file.size - 1) : file.size - 1;
  return offset > end ? null : { offset, length: end - offset + 1 };
}

// Uploads always get new keys. Resolve HTTP conditions once for both providers.
export async function readAttachment(store: AttachmentStore, key: string, request: Headers): Promise<Response | null> {
  if (key.split("/").some(part => !part || part === "." || part === "..")) return null;
  const headers = new Headers({ "cache-control": "private, no-store", "accept-ranges": "bytes", "x-content-type-options": "nosniff" });
  const validators = (file: FileInfo) => {
    headers.set("etag", file.etag);
    headers.set("last-modified", new Date(file.modified).toUTCString());
  };
  let range;
  if (["range", "if-match", "if-none-match", "if-modified-since", "if-unmodified-since"].some(h => request.has(h))) {
    const file = await store.head(key);
    if (!file) return null;
    validators(file);
    const status = precondition(request, file);
    if (status) return new Response(null, { status, headers });
    range = byteRange(request, file);
    if (range === null) {
      headers.set("content-range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`);
  }
  const file = await store.get(key, range);
  if (!file) return null;
  validators(file);
  headers.set("content-type", file.type);
  const inline = /^(image|video|audio)\/|^application\/pdf$/.test(file.type);
  headers.set("content-disposition", `${inline ? "inline" : "attachment"}; filename="${fileName(key.split("/").pop()!)}"`);
  return new Response(file.body, { headers, status: range ? 206 : 200 });
}
