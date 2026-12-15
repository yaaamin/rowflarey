import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ownerWithBase } from "./helpers";

class Client {
  cookie = "";
  constructor(public token?: string) {}
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { "x-rf": "1", ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await SELF.fetch("https://app.test" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const set = res.headers.get("Set-Cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  }
}

async function signup(email: string) {
  const c = new Client();
  const r = await c.req("POST", "/api/auth/signup", { email, password: "correct horse", name: email.split("@")[0] });
  expect(r.status).toBe(200);
  return c;
}

describe("HTTP API", () => {
  it("signs up, creates a base from a template and edits it", async () => {
    const c = await signup("owner@example.com");
    const me = await c.req("GET", "/api/auth/me");
    expect(me.json.user.email).toBe("owner@example.com");
    const ws = me.json.workspaces[0];
    const created = await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "crm" });
    expect(created.status).toBe(200);
    const baseId = created.json.id;
    const base = await c.req("GET", `/api/bases/${baseId}`);
    expect(base.json.schema.tables.map((t: any) => t.name)).toEqual(["Companies", "Contacts", "Deals"]);
    const deals = base.json.schema.tables.find((t: any) => t.name === "Deals");
    const q = await c.req("POST", `/api/bases/${baseId}/query`, { tableId: deals.id, limit: 5 });
    expect(q.json.ids).toHaveLength(5);
    expect(q.json.rows).toHaveLength(5);
    expect(q.json.total).toBe(16);
    const next = await c.req("POST", `/api/bases/${baseId}/query`, { tableId: deals.id, limit: 5, cursor: q.json.nextCursor, count: "defer" });
    expect(next.json.countPending).toBe(true);
    expect(next.json.total).toBeUndefined();
    expect(new Set([...q.json.ids, ...next.json.ids]).size).toBe(10);
    const count = await c.req("POST", `/api/bases/${baseId}/query`, { tableId: deals.id, count: "only", cursor: next.json.nextCursor });
    expect(count.json).toEqual({ total: 16, ids: [], rows: [] });
    const amount = base.json.schema.fields.find((f: any) => f.tableId === deals.id && f.name === "Amount");
    const upd = await c.req("POST", `/api/bases/${baseId}/rows`, { op: "update", tableId: deals.id, updates: [{ id: q.json.ids[0], cells: { [amount.id]: 12345 } }] });
    expect(upd.status).toBe(200);
    const stale = await c.req("POST", `/api/bases/${baseId}/query`, { tableId: deals.id, cursor: q.json.nextCursor });
    expect(stale.status).toBe(409);
    const changedTables = upd.json.changes.map((ch: any) => ch.tableId);
    // The company's pipeline rollup changes too.
    expect(changedTables).toContain(base.json.schema.tables.find((t: any) => t.name === "Companies").id);

    const csv = await SELF.fetch(`https://app.test/api/bases/${baseId}/export.csv?tableId=${deals.id}`, { headers: { Cookie: c.cookie } });
    const text = await csv.text();
    expect(text.split("\r\n")).toHaveLength(17);
    expect(text).toContain("12,345");
  });

  it("guards against CSRF and anonymous access", async () => {
    const c = await signup("csrf@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const res = await SELF.fetch(`https://app.test/api/workspaces/${ws.id}/bases`, { method: "POST", headers: { Cookie: c.cookie, "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(403);
    const anon = await new Client().req("GET", `/api/workspaces/${ws.id}/bases`);
    expect(anon.status).toBe(401);
    const other = await signup("other@example.com");
    expect((await other.req("GET", `/api/workspaces/${ws.id}/bases`)).status).toBe(404);
  });

  it("answers malformed row requests with 400", async () => {
    const x = await ownerWithBase("rows-malformed");
    const { schema } = (await x.c.req("GET", `/api/bases/${x.baseId}`)).json;
    const tableId = schema.tables[0].id;
    const url = `/api/bases/${x.baseId}/rows`;
    for (const body of [
      { op: "update", tableId, rows: [{ id: 1, cells: {} }] },
      { op: "update", tableId, updates: [{ cells: {} }] },
      { op: "update", tableId, updates: [{ id: 1, cells: "x" }] },
      { op: "create", tableId },
      { op: "create", tableId, rows: [5] },
      { op: "delete", tableId, ids: "1" },
      { op: "move", tableId },
      { op: "explode", tableId },
    ]) {
      const r = await x.c.req("POST", url, body);
      expect([r.status, typeof r.json.error], JSON.stringify(body)).toEqual([400, "string"]);
    }
  });

  it("invites members with roles", async () => {
    const owner = await signup("boss@example.com");
    const ws = (await owner.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await owner.req("POST", `/api/workspaces/${ws.id}/bases`, { name: "Shared" })).json.id;
    const inv = await owner.req("POST", `/api/workspaces/${ws.id}/invites`, { role: "viewer" });
    const viewer = new Client();
    expect((await viewer.req("POST", "/api/auth/signup", { email: "viewer@example.com", password: "password123", invite: inv.json.id })).status).toBe(200);
    const b = await viewer.req("GET", `/api/bases/${baseId}`);
    expect(b.json.role).toBe("viewer");
    const t = b.json.schema.tables[0];
    expect((await viewer.req("POST", `/api/bases/${baseId}/rows`, { op: "create", tableId: t.id, rows: [{}] })).status).toBe(403);
    const members = await owner.req("GET", `/api/workspaces/${ws.id}/members`);
    expect(members.json.map((m: any) => m.role).sort()).toEqual(["owner", "viewer"]);
  });

  it("returns select options that typecast created in the same write", async () => {
    const c = await signup("api-typecast@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "project-tracker" })).json.id;
    const api = new Client((await c.req("POST", "/api/tokens", { name: "ci" })).json.token);
    const created = await api.req("POST", `/api/v1/${baseId}/Tasks`, { fields: { Name: "New option", Status: "Brand new" }, typecast: true });
    expect(created.json.fields.Status).toBe("Brand new");
    const updated = await api.req("PATCH", `/api/v1/${baseId}/Tasks/${created.json.id}`, { fields: { Status: "Another new" }, typecast: true });
    expect(updated.json.fields.Status).toBe("Another new");
  });

  it("serves grouped aggregates to the app", async () => {
    const c = await signup("agg-route@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "crm" })).json.id;
    const schema = (await c.req("GET", `/api/bases/${baseId}`)).json.schema;
    const deals = schema.tables.find((t: any) => t.name === "Deals");
    const stage = schema.fields.find((f: any) => f.tableId === deals.id && f.name === "Stage");
    const r = await c.req("POST", `/api/bases/${baseId}/aggregate`, { tableId: deals.id, groupBy: [{ fieldId: stage.id }], fanOut: false, metrics: [{ fn: "count", as: "n" }] });
    expect(r.status).toBe(200);
    expect(r.json.total).toBe(16);
    expect(r.json.groups.reduce((n: number, g: any) => n + g.values.n, 0)).toBe(16);
    const bad = await c.req("POST", `/api/bases/${baseId}/aggregate`, { tableId: deals.id, metrics: [] });
    expect(bad.status).toBe(400);
  });

  it("serves the public REST API with personal access tokens", async () => {
    const c = await signup("api@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "project-tracker" })).json.id;
    const tok = await c.req("POST", "/api/tokens", { name: "ci" });
    const api = new Client(tok.json.token);
    const bases = await api.req("GET", "/api/v1/bases");
    expect(bases.json.bases.map((b: any) => b.id)).toContain(baseId);
    const list = await api.req("GET", `/api/v1/${baseId}/Tasks?pageSize=10&sort[0][field]=Estimate&sort[0][direction]=desc`);
    expect(list.json.records).toHaveLength(10);
    expect(list.json.offset).toBe("10");
    const sorted = `/api/v1/${baseId}/Tasks?sort[0][field]=Estimate&sort[0][direction]=desc`;
    const tail = await api.req("GET", `${sorted}&pageSize=10&offset=7&maxRecords=10`);
    expect(tail.json.records).toEqual(list.json.records.slice(7));
    expect(tail.json.offset).toBeUndefined();
    const formula = `${sorted}&filterByFormula=${encodeURIComponent("{Estimate} > 0")}`;
    const matches = await api.req("GET", formula);
    const first = await api.req("GET", `${formula}&pageSize=2&maxRecords=3`);
    expect(first.json.offset).toBe("2");
    const last = await api.req("GET", `${formula}&pageSize=2&offset=${first.json.offset}&maxRecords=3`);
    expect(last.json.offset).toBeUndefined();
    expect([...first.json.records, ...last.json.records]).toEqual(matches.json.records.slice(0, 3));
    expect((await api.req("GET", `${sorted}&offset=-1`)).status).toBe(422);
    expect((await api.req("GET", `${sorted}&filterByFormula=%7BMissing%7D`)).status).toBe(422);
    const est = list.json.records.map((r: any) => r.fields.Estimate);
    expect([...est].sort((a, b) => b - a)).toEqual(est);
    const filtered = await api.req("GET", `/api/v1/${baseId}/Tasks?filterByFormula=${encodeURIComponent('AND({Status} = "Done", {Estimate} > 5)')}`);
    expect(filtered.json.records.every((r: any) => r.fields.Status === "Done" && r.fields.Estimate > 5)).toBe(true);
    const created = await api.req("POST", `/api/v1/${baseId}/Tasks`, { records: [{ fields: { Name: "From API", Status: "Review", Project: ["Website relaunch"] } }], typecast: true });
    expect(created.status).toBe(200);
    const rec = created.json.records[0];
    expect(rec.fields.Status).toBe("Review");
    expect(rec.fields["Project owner"]).toEqual(["Ava Chen"]);
    const patched = await api.req("PATCH", `/api/v1/${baseId}/Tasks/${rec.id}`, { fields: { Estimate: 2 } });
    expect(patched.json.fields.Estimate).toBe(2);
    const bad = await api.req("PATCH", `/api/v1/${baseId}/Tasks/${rec.id}`, { fields: { "Project owner": "x" } });
    expect(bad.status).toBe(422);
    const del = await api.req("DELETE", `/api/v1/${baseId}/Tasks/${rec.id}`);
    expect(del.json.deleted).toBe(true);
    expect((await new Client("rf_wrong").req("GET", "/api/v1/bases")).status).toBe(401);
  });

  it("accepts public form submissions", async () => {
    const c = await signup("forms@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "project-tracker" })).json.id;
    const base = await c.req("GET", `/api/bases/${baseId}`);
    const form = base.json.schema.views.find((v: any) => v.type === "form");
    const share = await c.req("POST", `/api/bases/${baseId}/forms`, { viewId: form.id });
    const anon = new Client();
    const def = await anon.req("GET", `/api/forms/${share.json.shareId}`);
    expect(def.status).toBe(200);
    expect(def.json).toMatchObject({ layout: "classic", hideBranding: false });
    const appearance = { layout: "steps", hideBranding: true, companyName: "Example", accent: "#114477" };
    const intro = { kind: "text", id: "intro", heading: "Welcome", body: "Please enter your details." };
    await c.req("POST", `/api/bases/${baseId}/schema`, {
      op: "updateView", viewId: form.id, patch: { config: { form: {
        ...form.config.form, fields: [intro, ...form.config.form.fields],
        shareId: share.json.shareId, ...appearance, logo: "https://example.com/tracker.png",
      } } },
    });
    const updated = await anon.req("GET", `/api/forms/${share.json.shareId}`);
    expect(updated.json).toMatchObject(appearance);
    expect(updated.json.blocks).toEqual([{ ...intro, position: 0 }]);
    expect(updated.json.fields).toEqual(def.json.fields);
    expect(updated.json).not.toHaveProperty("logo");
    expect(updated.json).not.toHaveProperty("shareId");
    const nameField = def.json.fields.find((f: any) => f.name === "Name");
    const before = (await c.req("POST", `/api/bases/${baseId}/query`, { tableId: form.tableId, limit: 0 })).json.ids.length;
    const sub = await anon.req("POST", `/api/forms/${share.json.shareId}`, { cells: { [nameField.id]: "Submitted via form" } });
    expect(sub.status).toBe(200);
    const after = (await c.req("POST", `/api/bases/${baseId}/query`, { tableId: form.tableId, limit: 0, search: "Submitted via form" })).json.ids.length;
    expect(after).toBe(1);
    expect(before).toBe(240);
  });

  it("searches past the preloaded records of a form's link field, on the primary field only", async () => {
    const c = await signup("formlinks@example.com");
    const ws = (await c.req("GET", "/api/auth/me")).json.workspaces[0];
    const baseId = (await c.req("POST", `/api/workspaces/${ws.id}/bases`, { template: "project-tracker" })).json.id;
    const base = await c.req("GET", `/api/bases/${baseId}`);
    const form = base.json.schema.views.find((v: any) => v.type === "form");
    const share = (await c.req("POST", `/api/bases/${baseId}/forms`, { viewId: form.id })).json.shareId;
    const anon = new Client();
    const def = (await anon.req("GET", `/api/forms/${share}`)).json;
    const link = def.fields.find((f: any) => f.type === "link");
    const tableId = link.options.linkedTableId;
    const table = base.json.schema.tables.find((t: any) => t.id === tableId);
    const other = base.json.schema.fields.find((f: any) => f.tableId === tableId && f.id !== table.primaryFieldId && f.type === "text");
    const rows = Array.from({ length: 600 }, (_, i) => ({ cells: { [table.primaryFieldId]: `Bulk ${i}`, ...(other ? { [other.id]: "hidden-needle" } : {}) } }));
    expect((await c.req("POST", `/api/bases/${baseId}/rows`, { op: "create", tableId, rows })).status).toBe(200);

    expect((await anon.req("GET", `/api/forms/${share}`)).json.linkOptions[link.id].length).toBe(500);
    const hit = await anon.req("GET", `/api/forms/${share}/links/${link.id}?q=${encodeURIComponent("Bulk 599")}`);
    expect(hit.status).toBe(200);
    expect(hit.json.map((r: any) => r.t)).toEqual(["Bulk 599"]);
    if (other) expect((await anon.req("GET", `/api/forms/${share}/links/${link.id}?q=hidden-needle`)).json).toEqual([]);
    expect((await anon.req("GET", `/api/forms/${share}/links/nope?q=x`)).status).toBe(404);
  });

  it("reports the initialized instance's effective signup policy without caching it", async () => {
    const cfg = await new Client().req("GET", "/api/config");
    expect(cfg.json).toMatchObject({ setupRequired: false, signupOpen: true });
    expect(cfg.headers.get("Cache-Control")).toBe("no-store");
    expect(env.MODE).toBe("selfhost");
  });
});
