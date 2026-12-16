import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { HttpClient, ownerWithBase, signup, tokenFor } from "./helpers";

const root = "/api/admin/instance";
const directory = `${root}/directory`;
const proof = { credential: "correct horse", reason: "Ownership review" };
const temporary = { ...proof, duration: "hour", role: "viewer" };

async function fixture(tag: string) {
  const email = `${tag}-admin@example.com`;
  const admin = await signup(email);
  const actor = (await admin.req("GET", "/api/auth/me")).json.user.id;
  await env.DB.prepare("INSERT INTO instance_admins (user_id, granted_at) VALUES (?, ?)").bind(actor, Date.now()).run();
  const { c: owner, wsId, baseId } = await ownerWithBase(`${tag}-owner`, "blank");
  const ownerId = (await owner.req("GET", "/api/auth/me")).json.user.id;
  const grant = `${directory}/${wsId}/grant`;
  return { email, actor, admin, owner, ownerId, wsId, baseId, grant };
}

it("lists workspace metadata for all instance admins without granting access to records", async () => {
  const { admin, owner, wsId, baseId, grant } = await fixture("directory");
  const token = new HttpClient(await tokenFor(admin));
  expect((await new HttpClient().req("GET", directory)).status).toBe(401);
  expect((await owner.req("GET", directory)).status).toBe(403);
  expect((await token.req("GET", directory)).status).toBe(403);
  const listing = await admin.req("GET", directory);
  expect(listing.headers.get("cache-control")).toBe("private, no-store");
  expect(listing.json.workspaces).toContainEqual(expect.objectContaining({ id: wsId, role: null }));
  expect(JSON.stringify(listing.json)).not.toContain(baseId);
  expect((await admin.req("GET", `${directory}/${wsId}/members`)).status).toBe(200);
  expect((await admin.req("GET", `/api/workspaces/${wsId}/bases`)).status).toBe(404);
  expect((await admin.req("GET", `/api/bases/${baseId}`)).status).toBe(404);
  expect((await admin.req("POST", grant, temporary, { "x-rf": "" })).status).toBe(403);
  expect((await admin.req("POST", grant, { ...temporary, reason: "  " })).status).toBe(400);
  expect((await admin.req("POST", grant, { ...temporary, credential: "wrong" })).status).toBe(403);
  expect((await token.req("POST", grant, temporary)).status).toBe(403);
});

it("limits temporary grants to one session, expires them on read and records the actor", async () => {
  const { admin, actor, email, grant, wsId, baseId } = await fixture("grant");
  const second = new HttpClient();
  await second.req("POST", "/api/auth/login", { email, password: proof.credential });
  const token = new HttpClient(await tokenFor(admin));
  const result = await admin.req("POST", grant, temporary);
  expect(result.status).toBe(200);
  const path = `/api/bases/${baseId}`;
  expect((await admin.req("GET", path)).json.role).toBe("viewer");
  expect((await admin.req("POST", `/api/workspaces/${wsId}/bases`, {})).status).toBe(403);
  for (const client of [second, token]) expect((await client.req("GET", path)).status).toBe(404);
  const audit = (await admin.req("GET", directory)).json.audit;
  expect(audit).toContainEqual(expect.objectContaining({ actor_id: actor, workspace_id: wsId, prior_role: null,
    new_role: "viewer", reason: proof.reason, expires_at: result.json.expiresAt }));
  expect(JSON.stringify(audit)).not.toContain(proof.credential);
  await env.DB.prepare("UPDATE workspace_grants SET expires_at = 1 WHERE workspace_id = ?").bind(wsId).run();
  expect((await admin.req("GET", path)).status).toBe(404);
  expect((await admin.req("POST", grant, temporary)).status).toBe(200);
  expect((await admin.req("POST", `${directory}/${wsId}/end`, proof)).status).toBe(200);
  expect((await admin.req("GET", path)).status).toBe(404);
});

it("marks temporary owners and prevents them from managing service accounts", async () => {
  const { admin, grant, wsId, baseId } = await fixture("temporary-service");
  expect((await admin.req("POST", grant, { ...temporary, role: "owner" })).status).toBe(200);
  const me = await admin.req("GET", "/api/auth/me");
  expect(me.json.workspaces).toContainEqual(expect.objectContaining({ id: wsId, role: "owner", temporary: true }));
  const path = `/api/workspaces/${wsId}/service-accounts`;
  expect((await admin.req("GET", path)).status).toBe(403);
  expect((await admin.req("POST", path, { name: "Exporter", baseId })).status).toBe(403);
});

it("preserves a later membership change instead of restoring a stale role", async () => {
  const { admin, owner, actor, wsId, grant, baseId } = await fixture("membership");
  expect((await admin.req("POST", grant, { ...temporary, duration: "permanent" })).status).toBe(200);
  expect((await admin.req("POST", grant, { ...temporary, role: "owner" })).status).toBe(200);
  const path = `/api/workspaces/${wsId}/members/${actor}`;
  expect((await admin.req("PATCH", path, { role: "owner" })).status).toBe(403);
  expect((await owner.req("PATCH", path, { role: "editor" })).status).toBe(200);
  expect((await admin.req("GET", `/api/bases/${baseId}`)).json.role).toBe("editor");
  expect((await admin.req("POST", `${directory}/${wsId}/end`, proof)).status).toBe(409);
});

it("fails closed if the audit record cannot be persisted", async () => {
  const { admin, grant, baseId } = await fixture("rollback");
  await env.DB.prepare("CREATE TRIGGER deny_audit BEFORE INSERT ON instance_access_audit BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").run();
  try {
    for (const duration of ["permanent", "hour"]) {
      expect((await admin.req("POST", grant, { ...temporary, duration })).status).toBe(500);
      expect((await admin.req("GET", `/api/bases/${baseId}`)).status).toBe(404);
    }
  } finally {
    await env.DB.prepare("DROP TRIGGER deny_audit").run();
  }
});

it("protects the last active owner and administrator, revokes credentials and requires a new sign-in", async () => {
  const { admin, owner, actor, ownerId, grant, wsId } = await fixture("suspension");
  const token = new HttpClient(await tokenFor(owner));
  const path = `${root}/users/${ownerId}/suspension`;
  const suspend = { ...proof, suspended: true };
  expect((await admin.req("POST", `${root}/users/${actor}/suspension`, suspend)).status).toBe(400);
  expect((await admin.req("POST", path, suspend)).status).toBe(409);
  expect((await admin.req("POST", grant, { ...temporary, duration: "permanent", role: "owner" })).status).toBe(200);
  expect((await admin.req("POST", path, suspend)).status).toBe(200);
  for (const client of [token, owner]) expect((await client.req("GET", "/api/workspaces")).status).toBe(401);
  const login = { email: "suspension-owner@example.com", password: proof.credential };
  expect((await owner.req("POST", "/api/auth/login", login)).status).toBe(403);
  const membership = `/api/workspaces/${wsId}/members/${actor}`;
  expect((await admin.req("DELETE", membership)).status).toBe(400);
  expect((await admin.req("PATCH", membership, { role: "editor" })).status).toBe(400);
  expect((await admin.req("POST", path, { ...proof, suspended: false })).status).toBe(200);
  for (const client of [token, owner]) expect((await client.req("GET", "/api/workspaces")).status).toBe(401);
  expect((await owner.req("POST", "/api/auth/login", login)).status).toBe(200);
});

it("disconnects an open base when the final membership is removed", async () => {
  const { owner, wsId, baseId } = await fixture("socket");
  const invite = await owner.req("POST", `/api/workspaces/${wsId}/invites`, { role: "viewer" });
  const viewer = await signup("socket-viewer@example.com", invite.json.id);
  const id = (await viewer.req("GET", "/api/auth/me")).json.user.id;
  const response = await SELF.fetch(`https://app.test/api/bases/${baseId}/ws`, { headers: { Cookie: viewer.cookie, Upgrade: "websocket" } });
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  const closed = new Promise<number>(resolve => socket.addEventListener("close", event => resolve(event.code)));
  socket.accept();
  expect((await owner.req("DELETE", `/api/workspaces/${wsId}/members/${id}`)).status).toBe(200);
  expect(await closed).toBe(4403);
  expect((await viewer.req("GET", "/api/auth/me")).json.workspaces).toEqual([]);
});
