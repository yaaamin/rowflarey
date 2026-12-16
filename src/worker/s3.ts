import { AwsClient } from "aws4fetch";
import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import type { AttachmentStore, FileInfo } from "./attachments";
import type { Env } from "./env";
import { decryptSecret } from "./secrets";

const config = z.object({
  S3_ENDPOINT: z.url(),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
});
export function deploymentS3(env: Env) {
  return !!(env.S3_ENDPOINT || env.S3_BUCKET || env.S3_REGION || env.S3_ACCESS_KEY_ID || env.S3_SECRET_ACCESS_KEY);
}

export async function savedStorage(env: Env) {
  const row = await env.DB.prepare("SELECT revision, secret_enc FROM instance_storage WHERE id=1")
    .first<{ revision: string; secret_enc: string | null }>();
  if (!row || row.secret_enc === null) return { revision: row?.revision ?? "", settings: null };
  if (!env.SECRET_KEY) throw new Error("Missing storage credential key");
  const raw = JSON.parse(await decryptSecret(env.SECRET_KEY, row.secret_enc));
  if (raw.revision !== row.revision) throw new Error("Invalid storage revision");
  return { revision: row.revision, settings: config.parse(raw) };
}

const xml = new XMLBuilder({});
const parser = new XMLParser({ parseTagValue: false, trimValues: false, isArray: name => name === "Contents" || name === "Deleted" });
const listing = z.object({ ListBucketResult: z.object({
  Contents: z.array(z.object({ Key: z.string().min(1) })).default([]),
  IsTruncated: z.enum(["true", "false"]),
  NextContinuationToken: z.string().min(1).optional(),
}) });

async function document(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.includes("<!DOCTYPE") || XMLValidator.validate(text) !== true) throw new Error("Invalid S3 response");
  return parser.parse(text);
}

function metadata(headers: Headers): FileInfo {
  const etag = headers.get("etag");
  const modified = Date.parse(headers.get("last-modified") ?? "");
  const size = Number(headers.get("content-range")?.split("/")[1] ?? headers.get("content-length") ?? NaN);
  if (!etag || !Number.isFinite(modified) || !Number.isSafeInteger(size) || size < 0) throw new Error("Invalid S3 metadata");
  return { etag, modified, size, type: headers.get("content-type") ?? "application/octet-stream" };
}

// Workerd sends ordinary streams with chunked transfer encoding. S3 needs known
// part lengths, even when an import or browser upload has no Content-Length.
const PART_SIZE = 5 * 1024 * 1024;
async function* parts(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let buffer = new Uint8Array(64 * 1024);
  let used = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let i = 0; i < value.length;) {
        if (used === PART_SIZE) {
          yield buffer;
          buffer = new Uint8Array(PART_SIZE);
          used = 0;
        }
        const n = Math.min(value.length - i, PART_SIZE - used);
        if (used + n > buffer.length) {
          const bigger = new Uint8Array(PART_SIZE);
          bigger.set(buffer);
          buffer = bigger;
        }
        buffer.set(value.subarray(i, i + n), used);
        used += n;
        i += n;
      }
    }
    yield buffer.subarray(0, used);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function s3Store(env: Env): AttachmentStore {
  const parsed = config.safeParse(env);
  if (!parsed.success) throw new Error("Invalid S3 configuration");
  const settings = parsed.data;
  const endpoint = new URL(settings.S3_ENDPOINT);
  const local = endpoint.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if ((!local && endpoint.protocol !== "https:") || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/") {
    throw new Error("Expected an HTTPS S3 origin");
  }
  const client = new AwsClient({
    service: "s3", region: settings.S3_REGION, accessKeyId: settings.S3_ACCESS_KEY_ID,
    secretAccessKey: settings.S3_SECRET_ACCESS_KEY, retries: 0,
  });
  async function request(method: string, key: string | null, query: Record<string, string> = {}, init: RequestInit = {}) {
    // Never let URL normalization change the authorized base prefix.
    if (key !== null && key.split("/").some(p => !p || p === "." || p === "..")) throw new Error("Invalid attachment key");
    const path = key === null ? "" : "/" + key.split("/").map(encodeURIComponent).join("/");
    const url = new URL(`${endpoint.origin}/${settings.S3_BUCKET}${path}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const response = await client.fetch(url, { method, ...init, redirect: "manual" });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && key && (method === "HEAD" || method === "GET")) return response;
      throw new Error(`S3 ${method} failed (${response.status})`);
    }
    return response;
  }

  return {
    async head(key) {
      const response = await request("HEAD", key);
      return response.ok ? metadata(response.headers) : null;
    },
    async get(key, range) {
      const headers = new Headers();
      if (range) headers.set("range", `bytes=${range.offset}-${range.offset + range.length - 1}`);
      const response = await request("GET", key, {}, { headers });
      if (!response.ok) return null;
      const info = metadata(response.headers);
      const expected = range ? `bytes ${range.offset}-${range.offset + range.length - 1}/${info.size}` : null;
      if (!response.body || response.status !== (range ? 206 : 200) || response.headers.get("content-range") !== expected) {
        await response.body?.cancel();
        throw new Error("Unexpected S3 read response");
      }
      return { ...info, body: response.body };
    },
    async put(key, body, type) {
      const headers = { "content-type": type };
      let uploadId: string | undefined;
      let size = 0;
      const completed: { PartNumber: number; ETag: string }[] = [];
      try {
        for await (const part of parts(body)) {
          size += part.byteLength;
          if (!uploadId && part.byteLength < PART_SIZE) {
            const result = await request("PUT", key, {}, { headers, body: part });
            await result.body?.cancel();
            return size;
          }
          if (!uploadId) {
            const start = await request("POST", key, { uploads: "" }, { headers });
            const schema = z.object({ InitiateMultipartUploadResult: z.object({ UploadId: z.string().min(1) }) });
            uploadId = schema.parse(await document(start)).InitiateMultipartUploadResult.UploadId;
          }
          const number = completed.length + 1;
          const result = await request("PUT", key, { partNumber: String(number), uploadId }, { body: part });
          await result.body?.cancel();
          const etag = result.headers.get("etag");
          if (!etag) throw new Error("Missing S3 part ETag");
          completed.push({ PartNumber: number, ETag: etag });
        }
        const bodyXml = xml.build({ CompleteMultipartUpload: { Part: completed } });
        const result = await request("POST", key, { uploadId: uploadId! }, { body: bodyXml, headers: { "content-type": "application/xml" } });
        // S3 can return an embedded error with HTTP 200.
        z.object({ CompleteMultipartUploadResult: z.object({ ETag: z.string() }) }).parse(await document(result));
        return size;
      } catch (error) {
        if (uploadId) await request("DELETE", key, { uploadId }).catch(() => undefined);
        throw error;
      }
    },
    async list(prefix, cursor, limit) {
      const query: Record<string, string> = { "list-type": "2", prefix };
      if (limit) query["max-keys"] = String(limit);
      if (cursor) query["continuation-token"] = cursor;
      const page = listing.parse(await document(await request("GET", null, query))).ListBucketResult;
      const next = page.IsTruncated === "true" ? page.NextContinuationToken : undefined;
      if (page.IsTruncated === "true" && (!next || next === cursor)) throw new Error("Invalid S3 cursor");
      return { keys: page.Contents.map(item => item.Key), cursor: next };
    },
    async delete(keys) {
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        const body = xml.build({ Delete: { Object: batch.map(Key => ({ Key })) } });
        const digest = await crypto.subtle.digest("MD5", new TextEncoder().encode(body));
        const headers = { "content-type": "application/xml", "content-md5": btoa(String.fromCharCode(...new Uint8Array(digest))) };
        const result = await request("POST", null, { delete: "" }, { headers, body });
        const schema = z.object({ DeleteResult: z.object({ Error: z.never().optional(), Deleted: z.array(z.object({ Key: z.string() })) }) });
        const { Deleted } = schema.parse(await document(result)).DeleteResult;
        const deleted = new Set(Deleted.map(item => item.Key));
        if (batch.some(key => !deleted.has(key))) throw new Error("Incomplete S3 deletion");
      }
    },
  };
}
