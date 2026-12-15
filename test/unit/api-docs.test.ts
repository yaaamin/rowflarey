import { describe, expect, it } from "vitest";
import { buildOpenApi, scalarHtml } from "../../src/worker/api-docs";

describe("API documentation", () => {
  it("preserves detailed REST operations without duplicating renamed path parameters", () => {
    const spec = buildOpenApi([
      { method: "GET", path: "/api/v1/:base/:table" },
      { method: "GET", path: "/api/v1/bases/:base/tables" },
    ]);
    expect(spec.paths["/api/v1/{baseId}/{table}"].get).toHaveProperty("operationId");
    expect(spec.paths["/api/v1/{base}/{table}"]).toBeUndefined();
    expect(spec.paths["/api/v1/bases/{base}/tables"]).toBeUndefined();
    expect(spec.servers).toEqual([{ url: "/", description: "This Rowflarey instance" }]);
  });

  it("discovers application, wildcard and hosting routes but skips middleware", () => {
    const spec = buildOpenApi([
      { method: "ALL", path: "/api/*" },
      { method: "POST", path: "/api/hosting/:id" },
      { method: "GET", path: "/api/files/*" },
      { method: "POST", path: "/mcp" },
      { method: "GET", path: "/scalar" },
    ]);
    expect(spec.paths["/api/{wildcard}"]).toBeUndefined();
    expect(spec.paths["/scalar"]).toBeUndefined();
    expect(spec.paths["/api/hosting/{id}"].post).toMatchObject({
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    });
    expect(spec.paths["/api/files/{wildcard}"].get).toBeDefined();
    expect(spec.paths["/mcp"].post).toBeDefined();
  });

  it("serves the local document without a third-party request proxy", () => {
    expect(scalarHtml).toContain("'/openapi.json'");
    expect(scalarHtml).toContain("proxyUrl: ''");
    expect(scalarHtml).toContain("@scalar/api-reference@1.87.1");
    expect(scalarHtml).toContain("persistAuth: false");
    expect(scalarHtml).toContain('id="base"');
  });
});
