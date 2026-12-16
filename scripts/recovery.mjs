// The archive key never leaves the operator's machine. No plaintext temp files.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const encode = value => Buffer.from(JSON.stringify(value));
const format = "rowflare:archive:2";
const recoverySchema = 14;

function encrypt(key, label, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${format}:${label}`));
  return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(key, label, bytes) {
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(`${format}:${label}`));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
}

function remote(env, capture) {
  const url = new URL(env.RECOVERY_URL);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) || url.username || url.password || url.href !== `${url.origin}/`) {
    throw new Error("Use an HTTPS origin or loopback HTTP");
  }
  if (!/^[a-f0-9]{64}$/.test(env.RECOVERY_TOKEN ?? "")) throw new Error("Expected a 32-byte hex RECOVERY_TOKEN");
  return async (action, base, file, content) => {
    const headers = { authorization: `Bearer ${env.RECOVERY_TOKEN}`, "content-type": "application/json" };
    const message = JSON.stringify({ ...capture, base, action });
    if (file) {
      headers["x-recovery-command"] = message;
      headers["x-recovery-file"] = encodeURIComponent(JSON.stringify(file));
      headers["content-type"] = "application/octet-stream";
    }
    const response = await fetch(new URL("/api/_recovery", url), {
      method: "POST", redirect: "error", headers, body: file ? content : message,
    });
    if (!response.ok) throw new Error(`${action.op} failed (${response.status}) for ${base ?? "D1"} ${action.name ?? action.part?.name ?? ""}`);
    if (!file || content !== undefined) return response.json();
    const size = Number(response.headers.get("x-recovery-size"));
    if (!response.headers.has("x-recovery-type") || !response.headers.has("x-recovery-size")) throw new Error("Missing file metadata");
    const type = decodeURIComponent(response.headers.get("x-recovery-type"));
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length !== size || (file.size !== undefined && file.size !== size)) throw new Error("File length mismatch");
    return { body, type, size };
  };
}

// Collect file references while reading pages. This avoids a second full
// record scan and an unbounded file listing in a Durable Object RPC response.
function inventory(at) {
  const files = new Map(), fields = new Map(), physical = new Map();
  function remember(key) {
    if (typeof key !== "string") throw new Error("Invalid attachment reference");
    if (!files.has(key)) files.set(key, null);
  }
  function add({ name, columns, rows }) {
    const ids = fields.get(physical.get(name));
    if (!ids && !["_tables", "_fields", "_files", "_deleted"].includes(name)) return;
    for (const row of rows) {
      const get = field => row[columns.indexOf(field)];
      if (name === "_files") files.set(get("key"), get("size"));
      if (name === "_deleted" && get("expires") > at) JSON.parse(get("files")).forEach(remember);
      if (name === "_tables") physical.set(get("phys"), get("id"));
      if (name === "_fields" && get("type") === "attachment") {
        const table = get("table_id");
        if (!fields.has(table)) fields.set(table, []);
        fields.get(table).push(get("id"));
      }
      if (ids) {
        const cells = JSON.parse(get("data"));
        for (const id of ids) for (const attachment of cells[id] ?? []) remember(attachment.key);
      }
    }
  }
  return { files, add };
}

// A scope starts with a catalog, then table pages, then binary files. Only
// logical values enter the archive. Provider ETags and page cursors do not.
async function* walk(call, at, counts = { bases: 0, rows: 0, files: 0, fileBytes: 0 }) {
  const scopes = [undefined];
  for (const base of scopes) {
    const { names } = await call({ op: "catalog" }, base);
    const { files, add } = inventory(at);
    if (base) {
      counts.bases++;
      yield encode({ kind: "base", base });
    }
    for (const name of names) {
      let after, first = true;
      do {
        const { part, next } = await call({ op: "read", name, after }, base);
        if (!base && name === "bases") for (const row of part.rows) scopes.push(row[0]);
        counts.rows += part.rows.length;
        if (base) add(part);
        yield encode({ kind: "table", base, first, part });
        first = false;
        after = next;
      } while (after);
    }
    for (const [key, known] of files) {
      const { body, type, size } = await call({ op: "read", name: "file" }, base, { base, key, size: known ?? undefined });
      counts.files++;
      counts.fileBytes += size;
      const header = encode({ kind: "file", base, key, type, size });
      yield Buffer.concat([header, Buffer.from("\n"), body]);
    }
  }
}

async function compare(call, manifest) {
  let index = 0;
  for await (const bytes of walk(call, manifest.at)) {
    if (hash(bytes) !== manifest.parts[index]) throw new Error(`Readback mismatch at part ${index}`);
    index++;
  }
  if (index !== manifest.parts.length) throw new Error("Readback count mismatch");
}

export async function recovery(command, dir, env = process.env) {
  const started = Date.now();
  if (!["backup", "verify", "restore", "promote"].includes(command) || !dir) throw new Error("Usage: recovery <backup|verify|restore|promote> DIRECTORY");
  if (!/^[a-f0-9]{64}$/.test(env.ARCHIVE_KEY ?? "") || !env.ARCHIVE_KEY_ID || env.ARCHIVE_KEY === env.RECOVERY_TOKEN) {
    throw new Error("Set ARCHIVE_KEY_ID and an independent 32-byte hex ARCHIVE_KEY");
  }
  const key = Buffer.from(env.ARCHIVE_KEY, "hex");
  const file = name => path.join(dir, name);
  const save = (name, bytes) => writeFile(file(name), bytes, { mode: 0o600, flag: "wx" });
  let manifest;
  if (command === "backup") {
    const capture = { id: randomUUID(), at: started };
    const call = remote(env, capture);
    await mkdir(dir, { mode: 0o700 });
    const counts = { bases: 0, rows: 0, files: 0, fileBytes: 0 };
    manifest = { version: 2, d1: recoverySchema, storage: 3, keyId: env.ARCHIVE_KEY_ID, ...capture, counts, parts: [] };
    for await (const bytes of walk(call, manifest.at, counts)) {
      const i = manifest.parts.length;
      await save(`${i}.bin`, encrypt(key, `${capture.id}:${i}`, bytes));
      manifest.parts.push(hash(bytes));
    }
    // Do not publish a manifest for interrupted captures or a changed source.
    await compare(call, manifest);
  } else {
    manifest = JSON.parse(decrypt(key, "manifest", await readFile(file("manifest.bin"))));
    if (manifest.version !== 2 || manifest.d1 !== recoverySchema || manifest.storage !== 3 || manifest.keyId !== env.ARCHIVE_KEY_ID || !manifest.parts?.length) throw new Error("Wrong archive version or key ID");
  }
  const { id, at, parts } = manifest;
  const digest = hash(encode(manifest));
  async function part(i) {
    const bytes = decrypt(key, `${id}:${i}`, await readFile(file(`${i}.bin`)));
    if (hash(bytes) !== parts[i]) throw new Error(`Archive mismatch at part ${i}`);
    return bytes;
  }
  // Complete local preflight before changing the target. Authenticate again
  // during upload so a concurrent file replacement cannot change the restore.
  for (let i = 0; i < parts.length; i++) await part(i);
  if (command === "backup") {
    await save("manifest.tmp", encrypt(key, "manifest", encode(manifest)));
    await rename(file("manifest.tmp"), file("manifest.bin"));
  }
  if (command === "restore" || command === "promote") {
    const call = remote(env, { id, at, digest });
    if (command === "restore") await call({ op: "begin" });
    const bases = [];
    for (let i = 0; i < parts.length; i++) {
      const bytes = await part(i);
      const split = bytes.indexOf(10);
      const info = JSON.parse(bytes.subarray(0, split < 0 ? bytes.length : split));
      if (info.kind === "base") bases.push(info.base);
      if (command === "promote") continue;
      if (info.kind === "base") await call({ op: "fresh" }, info.base);
      else if (info.kind === "table") await call({ op: "write", first: info.first, part: info.part }, info.base);
      else if (info.kind === "file" && split >= 0) await call({ op: "fresh" }, info.base, info, bytes.subarray(split + 1));
      else throw new Error("Unknown archive part");
    }
    await compare(call, manifest);
    if (command === "restore") await call({ op: "verified" });
    else {
      for (const base of bases) await call({ op: "arm" }, base);
      await call({ op: "promote" });
    }
  }
  return { command, id, capturedAt: new Date(at).toISOString(), digest, counts: manifest.counts, parts: parts.length, elapsedMs: Date.now() - started };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  recovery(process.argv[2], process.argv[3]).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
