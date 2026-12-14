import { expect, it } from "vitest";
import { HttpClient, ownerWithBase, signup } from "./helpers";

it("keeps anonymous account discovery separate from authenticated workspace reads", async () => {
  const client = new HttpClient();
  const account = await client.req("GET", "/api/auth/me");
  expect(account.json).toEqual({ user: null, workspaces: [] });
  const list = await client.req("GET", "/api/workspaces");
  expect(list.status).toBe(401);
  expect(list.json).toEqual({ error: "Sign in required" });
  for (const response of [account, list]) {
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-request-id")).toBeTruthy();
  }
  expect(list.headers.get("x-request-id")).not.toBe(account.headers.get("x-request-id"));
});

it("returns the same memberships for account, list and bearer reads", async () => {
  const { c, wsId, baseId, token } = await ownerWithBase("read-owner");
  const second = await c.req("POST", "/api/workspaces", { name: "Second" });
  const list = await c.req("GET", "/api/workspaces");
  expect(list.json).toHaveLength(2);
  expect(list.json).toContainEqual({ id: second.json.id, name: "Second", role: "owner" });
  expect((await c.req("GET", "/api/auth/me")).json.workspaces).toEqual(list.json);
  expect((await new HttpClient(token).req("GET", "/api/workspaces")).json).toEqual(list.json);
  const bases = await c.req("GET", `/api/workspaces/${wsId}/bases`);
  expect(bases.json).toEqual([{ id: baseId, name: expect.any(String), color: expect.any(String), created_at: expect.any(Number) }]);
  expect((await c.req("GET", `/api/workspaces/${second.json.id}/bases`)).json).toEqual([]);
});

it("keeps the account after its last membership ends and rejects subsequent reads", async () => {
  const owner = await signup("read-admin@example.com");
  const ws = (await owner.req("GET", "/api/workspaces")).json[0].id;
  const invite = await owner.req("POST", `/api/workspaces/${ws}/invites`, { role: "viewer" });
  const viewer = await signup("read-viewer@example.com", invite.json.id);
  const user = (await viewer.req("GET", "/api/auth/me")).json.user;
  expect((await viewer.req("GET", `/api/workspaces/${ws}/members`)).status).toBe(200);
  expect((await viewer.req("POST", `/api/workspaces/${ws}/bases`, {})).status).toBe(403);
  expect((await owner.req("DELETE", `/api/workspaces/${ws}/members/${user.id}`)).status).toBe(200);
  expect((await viewer.req("GET", "/api/auth/me")).json).toEqual({ user, workspaces: [] });
  expect((await viewer.req("GET", "/api/workspaces")).json).toEqual([]);
  for (const id of [ws, "missing", "invalid%20id"]) {
    for (const route of ["bases", "members", "usage", "billing"]) {
      const response = await viewer.req("GET", `/api/workspaces/${id}/${route}`);
      expect(response.status).toBe(404);
      expect(response.json).toEqual({ error: "Workspace not found" });
    }
  }
});

it("still discovers workspace reads and writes in OpenAPI", async () => {
  const { json } = await new HttpClient().req("GET", "/openapi.json");
  for (const suffix of ["", "/{ws}/members", "/{ws}/bases", "/{ws}/usage", "/{ws}/billing"]) {
    expect(json.paths[`/api/workspaces${suffix}`].get).toBeDefined();
  }
  expect(json.paths["/api/workspaces/{ws}/bases"].post).toBeDefined();
});
