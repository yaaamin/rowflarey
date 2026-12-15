import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { HttpClient, ownerWithBase, signup } from "./helpers";

it("limits workspace service identities to their REST base and pauses access on restriction", async () => {
  const { c, wsId, baseId, token } = await ownerWithBase("service-scope", "blank");
  const ws = `/api/workspaces/${wsId}`;
  const path = `${ws}/service-accounts`;
  const other = (await c.req("POST", `${ws}/bases`, { template: "blank" })).json.id;
  const foreign = await ownerWithBase("service-foreign", "blank");
  const grant = { name: "Importer", baseId };
  const invite = await c.req("POST", `${ws}/invites`, { role: "admin" });
  const admin = await signup("service-admin@example.com", invite.json.id);
  expect((await admin.req("POST", path, grant)).status).toBe(403);
  expect((await admin.req("GET", path)).status).toBe(403);
  expect((await new HttpClient(token).req("POST", path, grant)).status).toBe(403);
  expect((await c.req("POST", path, { ...grant, baseId: foreign.baseId })).status).toBe(404);
  expect((await c.req("POST", path, { ...grant, level: "schema" })).status).toBe(400);
  expect((await c.req("POST", path, { ...grant, days: 366 })).status).toBe(400);
  const issued = await c.req("POST", path, grant);
  expect(issued.status).toBe(200);
  const reader = new HttpClient(issued.json.token);
  const list = () => reader.req("GET", "/api/v1/bases");
  expect((await list()).json.bases).toEqual([expect.objectContaining({ id: baseId, permissionLevel: "read" })]);
  expect((await reader.req("GET", `/api/v1/bases/${other}/tables`)).status).toBe(404);
  for (const url of [path, "/api/auth/me", `/api/bases/${baseId}`, "/api/tokens"]) {
    expect((await reader.req("GET", url)).status).toBe(403);
  }
  const tables = `/api/v1/bases/${baseId}/tables`;
  const table = (await reader.req("GET", tables)).json.tables[0].id;
  const records = `/api/v1/${baseId}/${table}`;
  expect((await reader.req("GET", records)).status).toBe(200);
  expect((await reader.req("POST", records, { fields: {} })).status).toBe(403);
  const write = await c.req("POST", path, { ...grant, level: "write" });
  expect((await new HttpClient(write.json.token).req("POST", records, { fields: {} })).status).toBe(200);
  await c.req("PUT", `/api/bases/${baseId}/access`, { restricted: true, userIds: [] });
  expect((await list()).json.bases).toEqual([]);
  expect((await reader.req("GET", tables)).status).toBe(404);
  expect((await c.req("POST", path, grant)).status).toBe(404);
  expect((await c.req("POST", `${path}/${issued.json.id}/rotate`, {})).status).toBe(404);
  expect((await c.req("DELETE", `${path}/${issued.json.id}`)).status).toBe(200);
});

it("rotates, expires and revokes credentials without recording secrets or failed changes in history", async () => {
  const { c, wsId, baseId } = await ownerWithBase("service-rotation", "blank");
  const path = `/api/workspaces/${wsId}/service-accounts`;
  const issued = await c.req("POST", path, { name: "Exporter", baseId });
  expect(issued.headers.get("cache-control")).toContain("no-store");
  const { id, token } = issued.json;
  const status = async (secret: string) => (await new HttpClient(secret).req("GET", "/api/v1/bases")).status;
  expect(await status(token)).toBe(200);
  const rotate = `${path}/${id}/rotate`;
  expect((await c.req("POST", rotate, { level: "write" })).status).toBe(400);
  const next = (await c.req("POST", rotate, { days: 1 })).json.token;
  expect(await status(token)).toBe(401);
  expect(await status(next)).toBe(200);
  const stored = await env.DB.prepare("SELECT token_hash FROM service_accounts WHERE id = ?").bind(id).first<string>("token_hash");
  expect(stored).toBeTruthy();
  expect(stored).not.toBe(next);
  const listed = (await c.req("GET", path)).json;
  for (const value of [token, next, stored, "token_hash", "credential_id"]) expect(JSON.stringify(listed)).not.toContain(value);
  await env.DB.prepare("UPDATE service_accounts SET expires_at = 0 WHERE id = ?").bind(id).run();
  expect(await status(next)).toBe(401);
  const restored = (await c.req("POST", rotate, {})).json.token;
  expect(await status(restored)).toBe(200);
  expect((await c.req("DELETE", `${path}/${id}`)).status).toBe(200);
  expect(await status(restored)).toBe(401);
  expect((await c.req("POST", rotate, {})).status).toBe(404);
  const history = (await c.req("GET", path)).json;
  expect(history.accounts).toEqual([]);
  const actor = (await c.req("GET", "/api/auth/me")).json.user.id;
  expect(history.events).toEqual(["revoke", "rotate", "rotate", "create"].map(action =>
    expect.objectContaining({ action, account_id: id, actor_id: actor, base_id: baseId, level: "read" })));
});
