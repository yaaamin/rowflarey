import { env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { HttpClient, ownerWithBase, signup, tokenFor } from "./helpers";
import { setMailerForTests, type AccountMail } from "../../src/worker/account-mail";
import { deliverAutomationNotification, deliverMentions, excerptOf, expireNotifications, MENTION_EMAILS_PER_HOUR } from "../../src/worker/notifications";
import type { CommentChange } from "../../src/worker/base/comments";
import type { Schema } from "../../src/shared/types";

afterEach(() => setMailerForTests(undefined));

async function setup(prefix: string) {
  const owner = await ownerWithBase(prefix, "blank");
  const base = `/api/bases/${owner.baseId}`;
  const join = async (role: string, name: string) => {
    const invite = await owner.c.req("POST", `/api/workspaces/${owner.wsId}/invites`, { role });
    const client = await signup(`${prefix}-${name}@example.com`, invite.json.id);
    const id = (await client.req("GET", "/api/auth/me")).json.user.id as string;
    await env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ?").bind(Date.now(), id).run();
    return { c: client, id };
  };
  const viewer = await join("viewer", "viewer");
  const editor = await join("editor", "editor");
  const ownerId = (await owner.c.req("GET", "/api/auth/me")).json.user.id as string;
  const created = await owner.c.req("POST", `${base}/schema`, { op: "createTable", name: "Tasks", emptyRows: 0, fields: [{ name: "Name", type: "text" }] });
  const tableId = created.json.id as string;
  const name = (created.json.schema as Schema).fields.find(f => f.tableId === tableId && f.name === "Name")!.id;
  const row = (await owner.c.req("POST", `${base}/rows`, { op: "create", tableId, rows: [{ cells: { [name]: "Launch plan" } }] })).json.changes[0].rows[0].id as number;
  const record = `${base}/records/${tableId}/${row}`;
  return { ...owner, base, ownerId, viewer, editor, tableId, row, record };
}

const inbox = async (c: HttpClient) => (await c.req("GET", "/api/notifications")).json;

it("delivers once per selected member and resolves everyone at run time", async () => {
  const t = await setup("notify-step");
  const req = { deliveryId: "1:s1", automationId: "a", name: "Tasks", audience: "selected" as const,
    userIds: [t.editor.id, t.editor.id, t.viewer.id, "unknown"], groupIds: [], subject: "New task", body: "Launch plan" };
  for (let i = 0; i < 2; i++) expect(await deliverAutomationNotification(env, t.baseId, req)).toHaveLength(2);
  expect((await inbox(t.c)).unread).toBe(0);
  expect((await inbox(t.viewer.c)).notifications).toMatchObject([{ kind: "automation", recordTitle: req.subject, excerpt: req.body, rowId: null }]);
  expect(await deliverAutomationNotification(env, t.baseId, { ...req, deliveryId: "2:s1", audience: "all" })).toHaveLength(3);
  expect((await inbox(t.editor.c)).unread).toBe(2);
});

it("requires a policy grant and hides group deliveries after a policy change", async () => {
  const t = await setup("notify-group");
  const policy = JSON.stringify({ automations: [{ id: "a", version: 2 }] });
  await env.DB.prepare("INSERT INTO enterprise_policies VALUES (?, 'v1', ?)").bind(t.baseId, policy).run();
  for (const user of [t.viewer, t.editor]) {
    await env.DB.prepare("INSERT INTO enterprise_members VALUES (?, ?, ?, 'Team')").bind(t.baseId, t.wsId, user.id).run();
  }
  const req = { deliveryId: "1:s1", automationId: "a", name: "Tasks", audience: "selected" as const,
    userIds: [t.editor.id], groupIds: ["Team"], subject: "Task update", body: "Ready", tableId: t.tableId, rowId: t.row };
  expect(await deliverAutomationNotification(env, t.baseId, req)).toEqual([]);
  expect(await deliverAutomationNotification(env, t.baseId, { ...req, version: 2 })).toHaveLength(2);
  expect((await inbox(t.viewer.c)).notifications).toMatchObject([{ limitedReader: true, rowId: null }]);
  await env.DB.prepare("UPDATE enterprise_policies SET revision='v2' WHERE base_id=?").bind(t.baseId).run();
  expect((await inbox(t.viewer.c)).unread).toBe(0);
});

it("notifies mentioned people, not the author or bystanders, with names in the excerpt", async () => {
  const t = await setup("notify-basic");
  const res = await t.viewer.c.req("POST", `${t.record}/comments`, { body: `Thanks @[${t.editor.id}], see @[${t.viewer.id}]` });
  expect(res.status).toBe(201);
  const mine = await inbox(t.editor.c);
  expect(mine.unread).toBe(1);
  expect(mine.notifications[0]).toMatchObject({
    kind: "mention", baseId: t.baseId, tableId: t.tableId, rowId: t.row, commentId: res.json.comment.id, actorId: t.viewer.id,
    recordTitle: "Launch plan", excerpt: "Thanks @notify-basic-editor, see @notify-basic-viewer", readAt: null,
  });
  expect((await inbox(t.viewer.c)).unread).toBe(0);
  expect((await inbox(t.c)).unread).toBe(0);
});

it("notifies only people an edit newly mentions, and withdraws unread notifications with the comment", async () => {
  const t = await setup("notify-edit");
  const first = (await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}]` })).json.comment;
  await t.c.req("PATCH", `${t.base}/comments/${first.id}`, { body: `@[${t.editor.id}] and @[${t.viewer.id}]` });
  expect((await inbox(t.editor.c)).notifications).toHaveLength(1);
  expect((await inbox(t.viewer.c)).notifications).toHaveLength(1);

  const read = (await inbox(t.viewer.c)).notifications[0].id;
  expect((await t.viewer.c.req("POST", "/api/notifications/read", { ids: [read] })).json.unread).toBe(0);
  await t.c.req("DELETE", `${t.base}/comments/${first.id}`);
  expect((await inbox(t.editor.c)).notifications).toHaveLength(0);
  expect((await inbox(t.viewer.c)).notifications).toHaveLength(1);
});

it("marks notifications read by record and all at once", async () => {
  const t = await setup("notify-read");
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}] one` });
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}] two` });
  expect((await t.editor.c.req("GET", "/api/notifications/count")).json.unread).toBe(2);
  const byRecord = await t.editor.c.req("POST", "/api/notifications/read", { baseId: t.baseId, tableId: t.tableId, rowId: t.row });
  expect(byRecord.json.unread).toBe(0);
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}] three` });
  expect((await t.editor.c.req("GET", "/api/notifications?unread=1")).json.notifications).toHaveLength(1);
  expect((await t.editor.c.req("POST", "/api/notifications/read", { all: true })).json.unread).toBe(0);
  expect((await t.editor.c.req("POST", "/api/notifications/read", {})).status).toBe(400);
  const api = new HttpClient(await tokenFor(t.editor.c));
  expect((await api.req("GET", "/api/notifications")).status).toBe(403);
});

it("hides notifications from people who lose access, and leaves out excerpts on restricted bases", async () => {
  const t = await setup("notify-access");
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.viewer.id}] before` });
  expect((await inbox(t.viewer.c)).unread).toBe(1);
  expect((await t.c.req("PUT", `${t.base}/access`, { restricted: true, userIds: [t.editor.id] })).status).toBe(200);
  expect(await inbox(t.viewer.c)).toMatchObject({ unread: 0, notifications: [] });
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}] secret plans` });
  expect((await inbox(t.editor.c)).notifications[0]).toMatchObject({ excerpt: "", recordTitle: "Launch plan" });
});

it("emails verified people with mention emails on, up to the hourly cap", async () => {
  const sent: AccountMail[] = [];
  setMailerForTests(async m => void sent.push(m));
  const t = await setup("notify-mail");
  const unverified = await signup("notify-mail-unverified@example.com", (await t.c.req("POST", `/api/workspaces/${t.wsId}/invites`, { role: "editor" })).json.id);
  const unverifiedId = (await unverified.req("GET", "/api/auth/me")).json.user.id as string;
  await env.DB.prepare("UPDATE users SET email_verified_at = NULL WHERE id = ?").bind(unverifiedId).run();
  expect((await t.viewer.c.req("PUT", "/api/notifications/settings", { emailMentions: false })).json.emailMentions).toBe(false);
  expect((await t.viewer.c.req("GET", "/api/notifications/settings")).json).toEqual({ emailMentions: false, emailAvailable: true, emailVerified: true });

  const pending: Promise<unknown>[] = [];
  let commentId = 1000;
  const deliver = (mentioned: string[], restricted = false) => deliverMentions(env, {
    workspaceId: t.wsId, base: { id: t.baseId, name: "Roadmap", restricted }, actor: { userId: t.ownerId, name: "Olive" },
    change: {
      recordTitle: "Launch plan", mentioned,
      comment: { id: ++commentId, tableId: t.tableId, rowId: t.row, parentId: null, author: t.ownerId, authorName: "Olive", body: "Ready?", mentions: mentioned, createdAt: Date.now(), editedAt: null, deleted: false },
    } satisfies CommentChange,
    origin: "https://rowflare.example", stub: { notifyUsers: async () => undefined }, waitUntil: p => void pending.push(p),
  });

  sent.length = 0; // Sign-up verification emails.
  expect(await deliver([t.editor.id, t.viewer.id, unverifiedId])).toHaveLength(3);
  await Promise.all(pending.splice(0));
  expect(sent.map(m => m.to)).toEqual(["notify-mail-editor@example.com"]);
  expect(sent[0].subject).toBe("Olive mentioned you on Launch plan");
  expect(sent[0].body).toContain(`https://rowflare.example/base/${t.baseId}/${t.tableId}?record=${t.row}`);
  expect(sent[0].body).toContain('"Ready?"');

  for (let i = 1; i < MENTION_EMAILS_PER_HOUR + 2; i++) {
    await deliver([t.editor.id]);
    await Promise.all(pending.splice(0));
  }
  expect(sent.filter(m => m.to === "notify-mail-editor@example.com")).toHaveLength(MENTION_EMAILS_PER_HOUR);
  expect((await inbox(t.editor.c)).unread).toBe(MENTION_EMAILS_PER_HOUR + 2);
});

it("sends no email and still notifies when the instance has no mail", async () => {
  setMailerForTests(null);
  const t = await setup("notify-nomail");
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}]` });
  expect((await inbox(t.editor.c)).unread).toBe(1);
  expect((await t.editor.c.req("GET", "/api/notifications/settings")).json.emailAvailable).toBe(false);
});

it("expires read notifications after 30 days and unread ones after 90", async () => {
  const t = await setup("notify-expiry");
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.editor.id}] a` });
  await t.c.req("POST", `${t.record}/comments`, { body: `@[${t.viewer.id}] b` });
  const day = 86_400_000;
  await t.editor.c.req("POST", "/api/notifications/read", { all: true });
  await expireNotifications(env, Date.now() + 31 * day);
  expect((await inbox(t.editor.c)).notifications).toHaveLength(0);
  expect((await inbox(t.viewer.c)).notifications).toHaveLength(1);
  await expireNotifications(env, Date.now() + 91 * day);
  expect((await inbox(t.viewer.c)).notifications).toHaveLength(0);
});

it("writes excerpts with names and a length limit", () => {
  const names = new Map([["usr1", "Ann"]]);
  expect(excerptOf("Hi  @[usr1]\nand @[usr2]", names)).toBe("Hi @Ann and @someone");
  expect(excerptOf("x".repeat(300), names)).toHaveLength(200);
});
