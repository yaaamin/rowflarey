import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import { Validator } from "@cfworker/json-schema";
import { addViewer, HttpClient, ownerWithBase, signup } from "./helpers";

it("serves public Scalar and OpenAPI endpoints with registered routes", async () => {
  const html = await SELF.fetch("https://app.test/scalar");
  expect(html.status).toBe(200);
  expect(html.headers.get("content-type")).toContain("text/html");
  expect(await html.text()).toContain('id="base"');

  const response = await SELF.fetch("https://app.test/openapi.json");
  expect(response.status).toBe(200);
  const spec = await response.json() as { paths: Record<string, unknown> };
  expect(spec.paths["/api/auth/me"]).toBeDefined();
  expect(spec.paths["/api/v1/{baseId}/{table}"]).toBeDefined();
  expect(spec.paths["/api/v1/{base}/{table}"]).toBeUndefined();
});

it("isolates live metadata and supports sessions, tokens, viewer permissions and revocation", async () => {
  const x = await ownerWithBase("docs-private", "project-tracker");
  const path = `/api/bases/${x.baseId}/openapi.json`;
  const anon = await new HttpClient().req("GET", path);
  expect(anon.status).toBe(401);
  expect(anon.headers.get("cache-control")).toBe("private, no-store");
  const other = await signup("docs-outsider@example.com");
  const denied = await other.req("GET", path);
  expect(denied.status).toBe(404);
  expect(JSON.stringify(denied.json)).not.toContain("Tasks");
  expect(denied.headers.get("cache-control")).toBe("private, no-store");

  const session = await x.c.req("GET", path);
  expect(session.status).toBe(200);
  expect(session.headers.get("cache-control")).toBe("private, no-store");
  const api = new HttpClient(x.token);
  const tokenSpec = await api.req("GET", path);
  expect(tokenSpec.json).toEqual(session.json);
  expect(JSON.stringify(tokenSpec.json)).not.toContain(x.token);
  expect((await api.req("GET", "/api/v1/bases")).headers.get("cache-control")).toBe("private, no-store");
  expect((await api.req("GET", path + "?fieldKeys=bad")).status).toBe(400);

  const schema = (await x.c.req("GET", `/api/bases/${x.baseId}`)).json.schema;
  const table = schema.tables.find((t: any) => t.name === "Tasks");
  const tablePath = `/api/v1/${x.baseId}/${table.id}`;
  expect(session.json.paths[tablePath].post).toBeDefined();
  const viewer = new HttpClient(await addViewer(x.c, x.wsId, "docs-viewer@example.com"));
  const readOnly = await viewer.req("GET", path);
  expect(readOnly.status).toBe(200);
  expect(readOnly.json.paths[tablePath].get).toBeDefined();
  expect(readOnly.json.paths[tablePath].post).toBeUndefined();
  expect((await viewer.req("POST", tablePath, { fields: { Name: "Forbidden" } })).status).toBe(403);

  const tokens = (await x.c.req("GET", "/api/tokens")).json;
  await x.c.req("DELETE", `/api/tokens/${tokens[0].id}`);
  expect((await api.req("GET", path)).status).toBe(401);
});

it("documents real REST bodies/responses and refreshes live table changes", async () => {
  const x = await ownerWithBase("docs-contracts", "project-tracker");
  const api = new HttpClient(x.token);
  const path = `/api/bases/${x.baseId}/openapi.json`;
  const spec = (await api.req("GET", path)).json;
  const schema = (await x.c.req("GET", `/api/bases/${x.baseId}`)).json.schema;
  const table = schema.tables.find((t: any) => t.name === "Tasks");
  const field = schema.fields.find((f: any) => f.tableId === table.id && f.name === "Name");
  const tablePath = `/api/v1/${x.baseId}/${table.id}`;
  const validate = (subSchema: any, data: unknown) => {
    const result = new Validator({ ...subSchema, components: spec.components }, "2020-12").validate(data);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  };
  const body = { fields: { Name: "Docs contract", Estimate: 3, Status: "Review" } };
  validate(spec.paths[tablePath].post.requestBody.content["application/json"].schema, body);
  const created = await api.req("POST", tablePath, body);
  expect(created.status).toBe(200);
  validate(spec.paths[tablePath].post.responses[200].content["application/json"].schema, created.json);
  const list = await api.req("GET", tablePath + "?pageSize=1&fields[]=Name&sort[0][field]=Name&sort[0][direction]=asc");
  validate(spec.paths[tablePath].get.responses[200].content["application/json"].schema, list.json);
  expect(Object.keys(list.json.records[0].fields)).toEqual(["Name"]);
  const recordPath = tablePath + "/" + created.json.id;
  expect((await api.req("PATCH", recordPath, { fields: { Estimate: 4 } })).json.fields.Estimate).toBe(4);
  const replaced = await api.req("PUT", recordPath, { fields: { Name: "Replacement" } });
  expect(replaced.json.fields.Estimate).toBeUndefined();
  expect((await api.req("DELETE", recordPath)).json.deleted).toBe(true);

  const ids = (await api.req("GET", path + "?fieldKeys=ids")).json;
  const properties = Object.values(ids.components.schemas).find((s: any) => s.properties?.[field.id]) as any;
  expect(properties.properties[field.id].title).toBe("Name");
  const idList = await api.req("GET", tablePath + "?pageSize=1&returnFieldsByFieldId=true");
  const result = new Validator({ ...ids.paths[tablePath].get.responses[200].content["application/json"].schema, components: ids.components }, "2020-12").validate(idList.json);
  expect(result.errors).toEqual([]);

  expect((await x.c.req("POST", `/api/bases/${x.baseId}/schema`, { op: "updateTable", tableId: table.id, name: "Renamed tasks" })).status).toBe(200);
  const refreshed = (await api.req("GET", path)).json;
  expect(refreshed.paths[tablePath].get.summary).toContain("Renamed tasks");
  expect(refreshed.paths[tablePath].get.operationId).toBe(spec.paths[tablePath].get.operationId);
  expect(refreshed["x-rowflare-schema-version"]).toBeGreaterThan(spec["x-rowflare-schema-version"]);
});
