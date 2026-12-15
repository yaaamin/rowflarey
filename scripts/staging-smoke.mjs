// Only use a disposable Cloudflare staging account. Never follow redirects
// with session credentials or print response bodies to the workflow log.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const { STAGING_ORIGIN: origin, STAGING_SETUP_CODE: code, STAGING_PASSWORD: password, GITHUB_SHA: revision } = process.env;
if (!/^https:\/\/rowflarey-staging\.[a-z0-9-]+\.workers\.dev$/.test(origin) || !/^[a-f0-9]{40}$/.test(revision) || !password || password.length < 16) {
  throw new Error("Expected a staging origin, commit SHA and a dedicated password of at least 16 characters");
}

async function checkRevision() {
  for (let i = 0; i < 30; i++) {
    const response = await fetch(`${origin}/candidate-revision.txt?sha=${revision}`, { redirect: "error", cache: "no-store" });
    if (response.ok) {
      if ((await response.text()).trim() === revision) return;
    } else {
      await response.body?.cancel();
    }
    await delay(2000);
  }
  throw new Error("The staging origin did not return the expected revision");
}

let cookie = "";
const events = [];
async function request(label, path, { method = "GET", json, bytes, status = 200 } = {}) {
  const headers = { "x-rf": "1" };
  if (cookie) headers.cookie = cookie;
  if (json) headers["content-type"] = "application/json";
  if (bytes) headers["content-type"] = "application/octet-stream";
  const response = await fetch(origin + path, { method, headers, body: bytes ?? JSON.stringify(json), redirect: "error", signal: AbortSignal.timeout(30000) });
  const id = response.headers.get("x-request-id");
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error(`${label}: missing request ID`);
  if (response.status !== status) throw new Error(`${label}: HTTP ${response.status}, request ${id}`);
  events.push(`| ${label} | ${status} | ${id} |`);
  const session = response.headers.get("set-cookie");
  if (session) cookie = session.split(";", 1)[0];
  return response;
}
const post = (label, path, json, status) => request(label, path, { method: "POST", json, status });

await checkRevision();
const config = await (await request("Configuration", "/api/config")).json();
const login = { email: "candidate@example.com", password };
const claim = { ...login, name: "Staging operator", workspaceName: "Candidate rehearsal", code };
if (config.setupRequired) {
  if (!code || !config.setupConfigured) throw new Error("Bootstrap is required for this staging instance");
  await post("Claim instance", "/api/setup", claim, 201);
} else {
  await post("Sign in", "/api/auth/login", login);
}
if (!cookie) throw new Error("Missing staging session");
try {
  await post("Reject second claim", "/api/setup", claim, 409);
  const [workspace] = await (await request("List workspaces", "/api/workspaces")).json();
  if (!workspace || workspace.role !== "owner") throw new Error("Expected a staging owner");
  const marker = randomUUID();
  const { id } = await (await post("Create disposable base", `/api/workspaces/${workspace.id}/bases`, { name: `Candidate ${marker}`, template: "blank" })).json();
  if (!/^app[A-Za-z0-9]+$/.test(id)) throw new Error("Unexpected base identifier");
  const base = `/api/bases/${id}`;
  try {
    const { schema } = await (await request("Load schema", base)).json();
    const { id: tableId, primaryFieldId } = schema.tables[0];
    const window = async () => (await post("Read grid window", `${base}/query`, { tableId, limit: 1 })).json();
    const [row] = (await window()).rows;
    await post("Edit record", `${base}/rows`, { clientId: marker, op: "update", tableId, updates: [{ id: row.id, revision: row.revision, cells: { [primaryFieldId]: marker } }] });
    if ((await window()).rows[0]?.cells[primaryFieldId] !== marker) throw new Error("Record readback failed");
    const uploaded = await request("Upload file", `${base}/attachments?name=probe.bin`, { method: "POST", bytes: Buffer.from(marker) });
    const { key } = await uploaded.json();
    const file = await request("Read file", `/api/files/${encodeURIComponent(key)}`);
    if (await file.text() !== marker) throw new Error("Attachment readback failed");
  } finally {
    await request("Delete disposable base", base, { method: "DELETE" });
  }
} finally {
  await post("Sign out", "/api/auth/logout", {});
}
console.log(`Staging revision: ${revision}\n\n| Operation | HTTP | Request ID |\n| --- | --- | --- |\n${events.join("\n")}`);
