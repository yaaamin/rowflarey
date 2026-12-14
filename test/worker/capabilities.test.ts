import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { call, HttpClient, mcpClient, ownerWithBase, signup, tokenFor } from "./helpers";

async function token(c: HttpClient, options: Record<string, unknown>) {
  const issued = await c.req("POST", "/api/tokens", { name: "Integration", ...options });
  expect(issued.status).toBe(200);
  return { client: new HttpClient(issued.json.token), secret: issued.json.token as string, id: issued.json.id as string };
}

it("separates record writes, schema edits, membership administration and ownership", async () => {
  const { c, wsId, baseId } = await ownerWithBase("cap-roles", "blank");
  const ws = `/api/workspaces/${wsId}`;
  const base = `/api/bases/${baseId}`;
  const invite = await c.req("POST", `${ws}/invites`, { role: "editor" });
  const member = await signup("cap-editor@example.com", invite.json.id);
  const me = (await member.req("GET", "/api/auth/me")).json.user;
  const owner = (await c.req("GET", "/api/auth/me")).json.user;
  const tableId = (await member.req("GET", base)).json.schema.tables[0].id;
  const update = { op: "create", tableId, rows: [{ cells: {} }] };
  const create = { op: "createTable", name: "Review", emptyRows: 0 };
  expect((await member.req("POST", `${base}/rows`, update)).status).toBe(200);
  expect((await member.req("POST", `${base}/schema`, create)).status).toBe(403);
  expect((await member.req("GET", `${base}/automations`)).status).toBe(403);
  expect((await member.req("POST", `${ws}/bases`, {})).status).toBe(403);
  expect((await c.req("PATCH", `${ws}/members/${me.id}`, { role: "creator" })).status).toBe(200);
  expect((await member.req("POST", `${base}/schema`, create)).status).toBe(200);
  expect((await member.req("GET", `${base}/access`)).status).toBe(403);
  expect((await member.req("POST", `${ws}/invites`, { role: "viewer" })).status).toBe(403);
  await c.req("PATCH", `${ws}/members/${me.id}`, { role: "admin" });
  expect((await member.req("POST", `${ws}/invites`, { role: "viewer" })).status).toBe(200);
  expect((await member.req("POST", `${ws}/invites`, { role: "owner" })).status).toBe(403);
  expect((await member.req("PATCH", `${ws}/members/${me.id}`, { role: "owner" })).status).toBe(403);
  expect((await member.req("DELETE", `${ws}/members/${owner.id}`)).status).not.toBe(200);
  expect((await member.req("DELETE", base)).status).toBe(403);
});

it("applies two private allowlists independently across two workspaces, REST, MCP, files and public views", async () => {
  const a = await ownerWithBase("cap-a", "blank");
  const b = await ownerWithBase("cap-b", "blank");
  const invite = async (x: typeof a) => (await x.c.req("POST", `/api/workspaces/${x.wsId}/invites`, { role: "editor" })).json.id;
  const member = await signup("matrix@example.com", await invite(a));
  await member.req("POST", `/api/invites/${await invite(b)}/accept`);
  const id = (await member.req("GET", "/api/auth/me")).json.user.id;
  const outsider = (await b.c.req("GET", "/api/auth/me")).json.user.id;
  const endpoint = (base: string) => `/api/bases/${base}/access`;
  const restrict = (x: typeof a, userIds: string[]) => x.c.req("PUT", endpoint(x.baseId), { restricted: true, userIds });
  const info = (await b.c.req("GET", `/api/bases/${b.baseId}`)).json;
  const share = `/api/bases/${b.baseId}/views/${info.schema.views[0].id}/share`;
  const shareId = (await b.c.req("POST", share, {})).json.shareId;
  const upload = await SELF.fetch(`https://app.test/api/bases/${b.baseId}/attachments?name=sample.txt`, {
    method: "POST", headers: { Cookie: b.c.cookie, "x-rf": "1", "Content-Type": "text/plain" }, body: "sample",
  });
  const { key } = await upload.json<{ key: string }>();
  const file = `/api/files/${key}`;
  expect((await member.req("GET", file)).status).toBe(200);
  expect((await restrict(a, [outsider])).status).toBe(400);
  expect((await restrict(a, [id])).status).toBe(200);
  expect((await restrict(b, [])).status).toBe(200);
  const api = new HttpClient(await tokenFor(member));
  expect((await member.req("GET", `/api/workspaces/${b.wsId}/bases`)).json).toEqual([]);
  expect((await member.req("GET", `/api/bases/${b.baseId}`)).status).toBe(404);
  expect((await member.req("GET", file)).status).toBe(404);
  expect((await api.req("GET", `/api/v1/${b.baseId}/tables`)).status).toBe(404);
  expect((await api.req("GET", "/api/v1/bases")).json.bases).toEqual([expect.objectContaining({ id: a.baseId })]);
  expect((await b.c.req("GET", `/api/bases/${b.baseId}`)).status).toBe(200);
  expect((await new HttpClient().req("GET", `/api/shared/${shareId}`)).status).toBe(404);
  expect((await b.c.req("POST", share, {})).status).toBe(403);
  const client = await mcpClient(api.token);
  try {
    const list = await call(client, "list_bases", {});
    expect(list.structuredContent.bases).toEqual([expect.objectContaining({ id: a.baseId })]);
    expect((await call(client, "describe_base", { baseId: b.baseId })).isError).toBe(true);
    await restrict(a, []);
    expect((await call(client, "list_bases", {})).structuredContent.bases).toEqual([]);
  } finally { await client.close(); }
  await b.c.req("PUT", endpoint(b.baseId), { restricted: false, userIds: [] });
  expect((await new HttpClient().req("GET", `/api/shared/${shareId}`)).status).toBe(200);
});

it("intersects scoped token access with resource membership, expiry and revocation", async () => {
  const { c, wsId, baseId } = await ownerWithBase("cap-token", "blank");
  const second = (await c.req("POST", `/api/workspaces/${wsId}/bases`, {})).json.id;
  const other = (await c.req("POST", "/api/workspaces", { name: "Other" })).json.id;
  expect((await c.req("POST", "/api/tokens", { workspaceId: other, baseId, level: "read" })).status).toBe(404);
  expect((await c.req("POST", "/api/tokens", { workspaceId: wsId, days: 0 })).status).toBe(400);
  const read = await token(c, { level: "read", days: 1, workspaceId: wsId, baseId });
  const list = await read.client.req("GET", "/api/v1/bases");
  expect(list.json.bases).toEqual([expect.objectContaining({ id: baseId, permissionLevel: "read" })]);
  expect((await read.client.req("GET", `/api/bases/${second}`)).status).toBe(404);
  expect((await read.client.req("GET", `/api/workspaces/${other}/bases`)).status).toBe(404);
  expect((await read.client.req("POST", `/api/bases/${baseId}/rows`, {})).status).toBe(403);
  expect((await read.client.req("POST", "/api/tokens", {})).status).toBe(403);
  const write = await token(c, { level: "write", workspaceId: wsId });
  expect((await write.client.req("GET", "/api/v1/bases")).json.bases).toHaveLength(2);
  expect((await write.client.req("POST", `/api/bases/${baseId}/schema`, {})).status).toBe(403);
  const mcp = await mcpClient(write.secret);
  try {
    expect((await call(mcp, "create_table", { baseId, name: "Blocked", fields: [{ name: "Name", type: "text" }] })).isError).toBe(true);
  } finally { await mcp.close(); }
  await env.DB.prepare("UPDATE token_policies SET expires_at = 1 WHERE token_id = ?").bind(read.id).run();
  expect((await read.client.req("GET", "/api/v1/bases")).status).toBe(401);
  await c.req("DELETE", `/api/tokens/${write.id}`);
  expect((await write.client.req("GET", "/api/v1/bases")).status).toBe(401);
});

it("revokes only the selected session and hides session hashes", async () => {
  const first = await signup("cap-sessions@example.com");
  const second = new HttpClient();
  await second.req("POST", "/api/auth/login", { email: "cap-sessions@example.com", password: "correct horse" });
  const sessions = (await first.req("GET", "/api/sessions")).json as { current: boolean; id: string }[];
  expect(sessions).toHaveLength(2);
  const other = sessions.find(s => !s.current)!;
  expect(await env.DB.prepare("SELECT id FROM sessions WHERE id = ?").bind(other.id).first()).toBeNull();
  const unrelated = await signup("cap-stranger@example.com");
  expect((await unrelated.req("DELETE", `/api/sessions/${other.id}`)).status).toBe(404);
  expect((await first.req("DELETE", `/api/sessions/${other.id}`)).status).toBe(200);
  expect((await second.req("GET", "/api/workspaces")).status).toBe(401);
  expect((await first.req("GET", "/api/workspaces")).status).toBe(200);
});
