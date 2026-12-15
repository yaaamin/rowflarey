import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { HttpClient, ownerWithBase, signup, tokenFor } from "./helpers";
import { mentionable } from "../../src/worker/routes-comments";
import { mentionsIn } from "../../src/worker/base/comments";
import type { Schema } from "../../src/shared/types";

async function setup(prefix: string) {
  const owner = await ownerWithBase(prefix, "blank");
  const base = `/api/bases/${owner.baseId}`;
  const join = async (role: string, name: string) => {
    const invite = await owner.c.req("POST", `/api/workspaces/${owner.wsId}/invites`, { role });
    const client = await signup(`${prefix}-${name}@example.com`, invite.json.id);
    return { c: client, id: (await client.req("GET", "/api/auth/me")).json.user.id as string };
  };
  const viewer = await join("viewer", "viewer");
  const editor = await join("editor", "editor");
  const outsider = await ownerWithBase(`${prefix}-outsider`, "blank");
  const outsiderId = (await outsider.c.req("GET", "/api/auth/me")).json.user.id as string;
  const ownerId = (await owner.c.req("GET", "/api/auth/me")).json.user.id as string;
  const created = await owner.c.req("POST", `${base}/schema`, { op: "createTable", name: "Tasks", emptyRows: 0, fields: [{ name: "Name", type: "text" }] });
  const tableId = created.json.id as string;
  const name = (created.json.schema as Schema).fields.find(f => f.tableId === tableId && f.name === "Name")!.id;
  const row = (await owner.c.req("POST", `${base}/rows`, { op: "create", tableId, rows: [{ cells: { [name]: "Plan" } }] })).json.changes[0].rows[0].id as number;
  const record = `${base}/records/${tableId}/${row}`;
  return { ...owner, base, ownerId, viewer, editor, outsiderId, tableId, name, row, record };
}

it("lets viewers comment, records only mentions of people with access and keeps threads one level deep", async () => {
  const t = await setup("comments-basic");
  const first = await t.viewer.c.req("POST", `${t.record}/comments`, { body: `  Hi @[${t.editor.id}] and @[${t.outsiderId}] and @[${t.viewer.id}]  ` });
  expect(first.status).toBe(201);
  expect(first.json.comment).toMatchObject({ body: `Hi @[${t.editor.id}] and @[${t.outsiderId}] and @[${t.viewer.id}]`, author: t.viewer.id, parentId: null, deleted: false });
  expect(first.json.comment.mentions).toEqual([t.editor.id, t.viewer.id]);

  const reply = await t.editor.c.req("POST", `${t.record}/comments`, { body: "Reply", parentId: first.json.comment.id });
  const nested = await t.c.req("POST", `${t.record}/comments`, { body: "Nested", parentId: reply.json.comment.id });
  expect(nested.json.comment.parentId).toBe(first.json.comment.id);

  const list = await t.editor.c.req("GET", `${t.record}/comments`);
  expect(list.status).toBe(200);
  expect(list.json).toMatchObject({ total: 3, next: null });
  expect(list.json.comments.map((c: { body: string }) => c.body)).toEqual([first.json.comment.body, "Reply", "Nested"]);
});

it("limits edits to authors and deletes to authors and base admins", async () => {
  const t = await setup("comments-rights");
  const mine = (await t.viewer.c.req("POST", `${t.record}/comments`, { body: "Mine" })).json.comment;
  expect((await t.editor.c.req("PATCH", `${t.base}/comments/${mine.id}`, { body: "Not yours" })).status).toBe(403);
  const edited = await t.viewer.c.req("PATCH", `${t.base}/comments/${mine.id}`, { body: "Mine, edited" });
  expect(edited.json.comment).toMatchObject({ body: "Mine, edited" });
  expect(edited.json.comment.editedAt).toEqual(expect.any(Number));
  expect((await t.editor.c.req("DELETE", `${t.base}/comments/${mine.id}`)).status).toBe(403);
  const removed = await t.c.req("DELETE", `${t.base}/comments/${mine.id}`);
  expect(removed.json.comment).toMatchObject({ deleted: true, body: "", mentions: [] });
  expect((await t.viewer.c.req("PATCH", `${t.base}/comments/${mine.id}`, { body: "Back" })).status).toBe(404);
  expect((await t.viewer.c.req("GET", `${t.record}/comments`)).json.total).toBe(0);
});

it("rejects empty, oversized and misplaced comments, tokens and outsiders", async () => {
  const t = await setup("comments-checks");
  expect((await t.viewer.c.req("POST", `${t.record}/comments`, { body: "   " })).status).toBe(400);
  expect((await t.viewer.c.req("POST", `${t.record}/comments`, { body: "x".repeat(10_001) })).status).toBe(400);
  expect((await t.viewer.c.req("POST", `${t.base}/records/${t.tableId}/999/comments`, { body: "Missing" })).status).toBe(404);
  const other = await t.c.req("POST", `${t.base}/rows`, { op: "create", tableId: t.tableId, rows: [{}] });
  const parent = (await t.c.req("POST", `${t.record}/comments`, { body: "Parent" })).json.comment.id;
  const elsewhere = `${t.base}/records/${t.tableId}/${other.json.changes[0].rows[0].id}/comments`;
  expect((await t.c.req("POST", elsewhere, { body: "Wrong thread", parentId: parent })).status).toBe(404);
  const api = new HttpClient(await tokenFor(t.c));
  expect((await api.req("GET", `${t.record}/comments`)).status).toBe(403);
  const stranger = await signup("comments-checks-stranger@example.com");
  expect((await stranger.req("GET", `${t.record}/comments`)).status).toBe(404);
});

it("lists only people who can open a restricted base, and not suspended accounts", async () => {
  const t = await setup("comments-restricted");
  const names = async (c: HttpClient, q = "") => ((await c.req("GET", `${t.base}/mentionable?q=${q}`)).json.people as { id: string }[]).map(p => p.id).sort();
  expect(await names(t.c)).toEqual([t.ownerId, t.viewer.id, t.editor.id].sort());
  expect(await names(t.c, "comments-restricted-ed")).toEqual([t.editor.id]);

  expect((await t.c.req("PUT", `${t.base}/access`, { restricted: true, userIds: [t.editor.id] })).status).toBe(200);
  expect(await names(t.c)).toEqual([t.ownerId, t.editor.id].sort());
  const comment = await t.editor.c.req("POST", `${t.record}/comments`, { body: `@[${t.viewer.id}] @[${t.ownerId}]` });
  expect(comment.json.comment.mentions).toEqual([t.ownerId]);
  expect((await t.viewer.c.req("GET", `${t.record}/comments`)).status).toBe(404);

  await env.DB.prepare("INSERT INTO suspended_accounts (user_id, suspended_at) VALUES (?, ?)").bind(t.editor.id, Date.now()).run();
  expect((await mentionable(env, t.wsId, t.baseId)).map(p => p.id)).toEqual([t.ownerId]);
});

it("lists only owners under an enterprise data policy", async () => {
  const t = await setup("comments-enterprise");
  await env.DB.prepare("INSERT INTO enterprise_policies (base_id, revision, policy) VALUES (?, 'r1', '{}')").bind(t.baseId).run();
  expect((await mentionable(env, t.wsId, t.baseId)).map(p => p.id)).toEqual([t.ownerId]);
  expect((await mentionable(env, t.wsId, t.baseId, { ids: [t.viewer.id, t.ownerId] })).map(p => p.id)).toEqual([t.ownerId]);
});

it("returns a record's activity newest first", async () => {
  const t = await setup("comments-activity");
  await t.editor.c.req("POST", `${t.base}/rows`, { op: "update", tableId: t.tableId, updates: [{ id: t.row, cells: { [t.name]: "Ship" } }] });
  const res = await t.viewer.c.req("GET", `${t.record}/activity`);
  expect(res.status).toBe(200);
  expect(res.json.entries.map((e: { kind: string }) => e.kind)).toEqual(["update", "create"]);
  expect(res.json.entries[0]).toMatchObject({ actor: t.editor.id, source: "user", fields: { [t.name]: { from: "Plan", to: "Ship" } } });
  expect((await t.viewer.c.req("GET", `${t.record}/activity?before=abc`)).status).toBe(400);
});

it("parses mention tokens", () => {
  expect(mentionsIn("@[usr1] hi @[usr2] @[usr1] @[bad id] @usr3")).toEqual(["usr1", "usr2"]);
});
