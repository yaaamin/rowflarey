import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { Schema } from "../../src/shared/types";
import type { BaseDO } from "../../src/worker/base-do";
import { NO_QUOTA } from "../../src/worker/auto/repo";
import { strongClaims } from "../../src/worker/oidc";
import { call, HttpClient, mcpClient, ownerWithBase, signup, tokenFor } from "./helpers";

it("requires recent verified MFA and the requested authentication context", () => {
  const claims = { sub: "example", email: "reader@example.org", email_verified: true, nonce: "nonce",
    auth_time: Math.floor(Date.now() / 1000), amr: ["mfa"] };
  expect(strongClaims(claims, "app", "nonce").sub).toBe("example");
  for (const patch of [{ nonce: "different" }, { email_verified: false }, { amr: ["pwd"] },
    { auth_time: claims.auth_time - 310 }, { aud: ["app", "other"] }, { azp: "other" }]) {
    expect(() => strongClaims({ ...claims, ...patch }, "app", "nonce")).toThrow();
  }
  expect(() => strongClaims(claims, "app", "nonce", "high")).toThrow();
  expect(strongClaims({ ...claims, amr: [], acr: "high" }, "app", "nonce", "high").sub).toBe("example");
});

it("projects only granted cells, respects private membership and pauses readers after schema changes", async () => {
  const { c, wsId, baseId } = await ownerWithBase("policy-owner", "blank");
  const base = `/api/bases/${baseId}`;
  const ws = `/api/workspaces/${wsId}`;
  const invite = await c.req("POST", `${ws}/invites`, { role: "creator" });
  const member = await signup("policy-reader@example.org", invite.json.id);
  const userId = (await member.req("GET", "/api/auth/me")).json.user.id;
  const token = await tokenFor(member);
  const created = await c.req("POST", `${base}/schema`, {
    op: "createTable", name: "People", emptyRows: 0,
    fields: [{ name: "Name", type: "text" }, { name: "Private", type: "text" }, { name: "Photo", type: "attachment" }],
  });
  const tableId = created.json.id;
  const fields = (created.json.schema as Schema).fields.filter(f => f.tableId === tableId);
  const name = fields.find(f => f.name === "Name")!.id;
  const hidden = fields.find(f => f.name === "Private")!.id;
  const photo = fields.find(f => f.name === "Photo")!.id;
  const view = await c.req("POST", `${base}/schema`, { op: "createView", tableId, view: { name: "People", type: "grid" } });
  const share = await c.req("POST", `${base}/views/${view.json.id}/share`, {});
  expect(share.status).toBe(200);
  const rows = await c.req("POST", `${base}/rows`, { op: "create", tableId,
    rows: ["Ava", "Ben"].map(value => ({ cells: { [name]: value, [hidden]: "not shared" } })) });
  expect(rows.status).toBe(200);
  const [first] = (await c.req("POST", `${base}/query`, { tableId, limit: 2 })).json.ids;
  const schema: Schema = (await c.req("GET", base)).json.schema;
  const policy = {
    roles: [{ id: "Directory", tables: [{ tableId, fieldIds: [name], recordIds: [first] }] }],
    groups: [{ id: "Team", roleId: "Directory", userIds: [userId] }],
  };
  const save = { revision: null, version: schema.version, policy };
  expect((await c.req("PUT", `${base}/policy`, { ...save, version: schema.version + 1 })).status).toBe(409);
  expect((await c.req("PUT", `${base}/policy`, { ...save, policy: { ...policy,
    roles: [{ id: "Directory", tables: [{ tableId, fieldIds: [photo], recordIds: "all" }] }] } })).status).toBe(400);
  const saved = await c.req("PUT", `${base}/policy`, save);
  expect(saved.status).toBe(200);
  expect((await c.req("PUT", `${base}/policy`, save)).status).toBe(409);
  const current = await c.req("GET", `${base}/policy`);
  expect(current.json.events).toHaveLength(1);
  expect(Object.keys(current.json.events[0]).sort()).toEqual(["action", "actor_id", "id", "occurred_at"]);
  const reader = `${base}/reader`;
  const page = await member.req("GET", reader);
  expect(page.json).toEqual({ tables: [{ id: tableId, name: "People" }], tableId,
    fields: [{ id: name, name: "Name" }], rows: [{ id: first, cells: { [name]: "Ava" } }], next: null });
  expect((await member.req("GET", `${reader}?after=${first}`)).json.rows).toEqual([]);
  expect((await member.req("GET", `${ws}/bases`)).json).toContainEqual(expect.objectContaining({ id: baseId, reader: true }));
  expect((await member.req("GET", `${ws}/usage`)).status).toBe(403);
  for (const path of [base, `${base}/ws`, `${base}/export.csv`, `${base}/automations`, `${reader}?tableId=unlisted`,
    `/api/v1/${baseId}/${tableId}`, `/api/shared/${share.json.shareId}`]) {
    expect((await member.req("GET", path)).status, path).toBe(404);
  }
  for (const path of ["query", "aggregate", "rows/get", "paths/explain", "ai/preview"]) {
    expect((await member.req("POST", `${base}/${path}`, { tableId })).status, path).toBe(404);
  }
  expect((await new HttpClient(token).req("GET", reader)).status).toBe(404);
  const client = await mcpClient(token);
  try {
    expect((await call(client, "describe_base", { baseId })).isError).toBe(true);
  } finally { await client.close(); }
  await c.req("PUT", `${base}/access`, { restricted: true, userIds: [] });
  expect((await member.req("GET", reader)).status).toBe(404);
  await c.req("PUT", `${base}/access`, { restricted: true, userIds: [userId] });
  expect((await member.req("GET", reader)).status).toBe(200);
  await c.req("POST", `${base}/schema`, { op: "createTable", name: "Other", emptyRows: 0 });
  expect((await member.req("GET", reader)).status).toBe(404);
  expect((await c.req("PUT", `${base}/policy`, { revision: saved.json.revision, policy: null })).status).toBe(200);
  expect((await member.req("GET", base)).status).toBe(200);
});

it("checks the queued automation version separately from the triggering user", async () => {
  const { c, baseId } = await ownerWithBase("policy-run", "blank");
  const base = `/api/bases/${baseId}`;
  const created = await c.req("POST", `${base}/automations`, { op: "create", name: "Notify", enabled: true,
    config: { trigger: { type: "webhook", token: "" }, steps: [{ id: "s1", type: "http", method: "POST", url: "https://example.org/", headers: [] }] } });
  expect(created.status).toBe(200);
  const { id, updatedAt } = created.json.automations[0];
  const version = (await c.req("GET", base)).json.schema.version;
  const policy = { roles: [], groups: [], automations: [{ id, version: updatedAt }] };
  expect((await c.req("PUT", `${base}/policy`, { revision: null, version, policy })).status).toBe(200);
  await runInDurableObject(env.BASE.get(env.BASE.idFromName(baseId)), async (i: BaseDO) => {
    let calls = 0;
    i.net = { http: async () => { calls++; return { status: 200, headers: {}, body: "" }; },
      email: async () => ({}), ai: async () => ({ text: "" }) };
    const enqueue = () => i.automations.enqueue(i.automations.get(id), { type: "webhook", by: "source", at: Date.now() }, [id], Date.now(), NO_QUOTA);
    expect(await i.engine.execute(enqueue())).toMatchObject({ status: "succeeded", executionIdentity: `auto:${id}`, trigger: { by: "source" } });
    const queued = enqueue();
    i.automations.apply({ userId: "owner", name: "Owner" }, { op: "update", id, name: "Changed" }, updatedAt);
    expect((await i.engine.execute(queued)).status).toBe("skipped");
    expect((await i.engine.execute(enqueue())).status).toBe("skipped");
    expect(calls).toBe(1);
  });
});
