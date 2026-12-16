// Automation notifications stay in the app. Comment mentions can also use the instance's mail
// (the account mailer). Workspace mail stays reserved for automation steps.
import { Hono } from "hono";
import { HttpError, requireUser, type AppContext, type BaseStub, type Vars } from "./access";
import { resolveAuth } from "./instance-auth";
import { instanceMailer, type AccountMail } from "./account-mail";
import type { Env } from "./env";
import type { NotificationRequest } from "./auto/types";
import type { CommentChange } from "./base/comments";
import { MENTION } from "./base/comments";
import { randomId } from "../shared/ids";
import { productName } from "../shared/product";
import type { AppNotification } from "../shared/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Mention emails per recipient per hour; later mentions stay in the app. */
export const MENTION_EMAILS_PER_HOUR = 10;
export const EXCERPT_LIMIT = 200;
const PAGE = 50;

/** The recipient can still open the base: the same rules as the mention picker. */
const canOpen = `EXISTS (SELECT 1 FROM members m WHERE m.workspace_id = n.workspace_id AND m.user_id = n.user_id
  AND NOT EXISTS (SELECT 1 FROM suspended_accounts x WHERE x.user_id = n.user_id)
  AND (m.role = 'owner' OR (n.reader_revision IS NULL AND NOT EXISTS (SELECT 1 FROM enterprise_policies e WHERE e.base_id = n.base_id))
    OR EXISTS (SELECT 1 FROM enterprise_policies p JOIN enterprise_members e ON e.base_id = p.base_id
      WHERE p.base_id = n.base_id AND p.revision = n.reader_revision AND e.user_id = n.user_id AND e.workspace_id = n.workspace_id))
  AND (m.role = 'owner' OR NOT EXISTS (SELECT 1 FROM restricted_bases r WHERE r.base_id = n.base_id)
    OR EXISTS (SELECT 1 FROM base_readers br WHERE br.base_id = n.base_id AND br.user_id = n.user_id)))`;

/** Resolve membership and check the policy grant in the same write. A resumed step keeps its original audience. */
export async function deliverAutomationNotification(env: Env, baseId: string, req: NotificationRequest) {
  const insert = env.DB.prepare(`INSERT INTO notifications
    (id,user_id,workspace_id,base_id,table_id,row_id,kind,actor_id,actor_name,record_title,excerpt,created_at,delivery_id,reader_revision)
    SELECT 'ntf_' || lower(hex(randomblob(16))), m.user_id,b.workspace_id,b.id,
      CASE WHEN m.role='owner' OR p.revision IS NULL THEN ? END,
      CASE WHEN m.role='owner' OR p.revision IS NULL THEN ? END,
      'automation',?,?,?,?,?,?,CASE WHEN m.role!='owner' THEN p.revision END
    FROM bases b JOIN members m ON m.workspace_id=b.workspace_id
    LEFT JOIN enterprise_policies p ON p.base_id=b.id
    LEFT JOIN enterprise_members e ON e.base_id=b.id AND e.workspace_id=b.workspace_id AND e.user_id=m.user_id
    WHERE b.id=? AND NOT EXISTS (SELECT 1 FROM notifications WHERE base_id=b.id AND delivery_id=?)
      AND (?='all' OR m.user_id IN (SELECT value FROM json_each(?)) OR e.group_id IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS (SELECT 1 FROM suspended_accounts WHERE user_id=m.user_id)
      AND (m.role='owner' OR NOT EXISTS (SELECT 1 FROM restricted_bases WHERE base_id=b.id)
        OR EXISTS (SELECT 1 FROM base_readers WHERE base_id=b.id AND user_id=m.user_id AND workspace_id=b.workspace_id))
      AND (p.revision IS NULL OR ((m.role='owner' OR e.group_id IS NOT NULL) AND EXISTS
        (SELECT 1 FROM json_each(p.policy,'$.automations') WHERE json_extract(value,'$.id')=? AND json_extract(value,'$.version')=?)))`)
    .bind(req.tableId ?? null, req.rowId ?? null, req.automationId, req.name, req.subject, req.body, Date.now(), req.deliveryId,
      baseId, req.deliveryId, req.audience, JSON.stringify(req.userIds), JSON.stringify(req.groupIds), req.automationId, req.version ?? null);
  const [, recipients] = await env.DB.batch<{ user_id: string }>([insert, env.DB.prepare("SELECT user_id FROM notifications WHERE base_id=? AND delivery_id=?").bind(baseId, req.deliveryId)]);
  return recipients.results.map(row => String(row.user_id));
}

/** Plain text of a comment with mentions written as names, cut to the excerpt length. */
export function excerptOf(body: string, names: ReadonlyMap<string, string>) {
  const text = body.replace(MENTION, (_, id: string) => `@${names.get(id) ?? "someone"}`).replace(/\s+/g, " ").trim();
  return text.length > EXCERPT_LIMIT ? `${text.slice(0, EXCERPT_LIMIT - 1)}…` : text;
}

export function mentionMail(to: string, n: { actorName: string; recordTitle: string; baseName: string; excerpt: string; link: string }): AccountMail {
  const quote = n.excerpt ? `\n"${n.excerpt}"\n` : "";
  return {
    to,
    subject: `${n.actorName} mentioned you on ${n.recordTitle}`,
    body: `${n.actorName} mentioned you in a comment on "${n.recordTitle}" in ${n.baseName}.\n${quote}\nOpen the record:\n${n.link}\n\nTo stop these emails, turn off mention emails in ${productName} under Settings, Account, Notifications.\n`,
  };
}

export interface MentionDelivery {
  workspaceId: string;
  base: { id: string; name: string; restricted: boolean };
  actor: { userId: string; name: string };
  change: CommentChange;
  origin: string;
  stub: Pick<BaseStub, "notifyUsers">;
  waitUntil: (p: Promise<unknown>) => void;
  now?: number;
}

/**
 * Records one notification per newly mentioned person, tells their open sockets, and sends emails in the background.
 * Mentions were checked against current access when the comment was saved. A repeat for the same comment is ignored.
 */
export async function deliverMentions(env: Env, d: MentionDelivery): Promise<string[]> {
  const { change, base } = d;
  const recipients = [...new Set(change.mentioned)].filter(id => id !== d.actor.userId);
  if (!recipients.length) return [];
  const now = d.now ?? Date.now();
  const { comment } = change;
  // Restricted and policy bases get no excerpt: email leaves the instance.
  let excerpt = "";
  if (!base.restricted) {
    const { results } = await env.DB.prepare("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(comment.mentions)).all<{ id: string; name: string }>();
    excerpt = excerptOf(comment.body, new Map(results.map(r => [r.id, r.name])));
  }
  const inserted = await env.DB.batch(recipients.map(userId => env.DB.prepare(`INSERT INTO notifications
    (id, user_id, workspace_id, base_id, table_id, row_id, comment_id, kind, actor_id, actor_name, record_title, excerpt, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, 'mention', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM members WHERE workspace_id = ? AND user_id = ?)
    ON CONFLICT (base_id, comment_id, user_id, kind) DO NOTHING RETURNING user_id`)
    .bind(randomId("ntf"), userId, d.workspaceId, base.id, comment.tableId, comment.rowId, comment.id, d.actor.userId, d.actor.name,
      change.recordTitle, excerpt, now, d.workspaceId, userId)));
  const delivered = inserted.flatMap(r => (r.results as { user_id: string }[]).map(x => x.user_id));
  if (!delivered.length) return [];
  await d.stub.notifyUsers(delivered);
  const mailer = instanceMailer(await resolveAuth(env));
  if (mailer) {
    const link = `${d.origin}/base/${encodeURIComponent(base.id)}/${encodeURIComponent(comment.tableId)}?record=${comment.rowId}`;
    d.waitUntil(sendMentionEmails(env, mailer, delivered, { base, comment, recordTitle: change.recordTitle, actorName: d.actor.name, excerpt, link, now }));
  }
  return delivered;
}

async function sendMentionEmails(env: Env, mailer: NonNullable<ReturnType<typeof instanceMailer>>, userIds: string[],
  n: { base: { id: string; name: string }; comment: { id: number }; recordTitle: string; actorName: string; excerpt: string; link: string; now: number }) {
  // Verified addresses only, with mention emails on, under the hourly cap.
  const { results } = await env.DB.prepare(`SELECT u.id, u.email FROM users u LEFT JOIN notification_settings s ON s.user_id = u.id
    WHERE u.id IN (SELECT value FROM json_each(?)) AND u.email_verified_at IS NOT NULL AND coalesce(s.email_mentions, 1) = 1
    AND (SELECT count(*) FROM notifications x WHERE x.user_id = u.id AND x.emailed_at > ?) < ?`)
    .bind(JSON.stringify(userIds), n.now - HOUR, MENTION_EMAILS_PER_HOUR).all<{ id: string; email: string }>();
  for (const user of results) {
    try {
      await mailer(mentionMail(user.email, { actorName: n.actorName, recordTitle: n.recordTitle, baseName: n.base.name, excerpt: n.excerpt, link: n.link }));
      await env.DB.prepare("UPDATE notifications SET emailed_at = ? WHERE base_id = ? AND comment_id = ? AND user_id = ? AND kind = 'mention'")
        .bind(Date.now(), n.base.id, n.comment.id, user.id).run();
    } catch {
      // The in-app notification stands; a failed email is not retried.
      console.error("mention email failed");
    }
  }
}

/** A deleted comment takes back the notifications nobody has read yet. */
export async function withdrawComment(env: Env, baseId: string, commentId: number) {
  await env.DB.prepare("DELETE FROM notifications WHERE base_id = ? AND comment_id = ? AND read_at IS NULL").bind(baseId, commentId).run();
}

/** Read notifications go after 30 days, unread ones after 90. */
export async function expireNotifications(env: Env, now = Date.now()) {
  await env.DB.prepare("DELETE FROM notifications WHERE (read_at IS NOT NULL AND read_at <= ?) OR created_at <= ?").bind(now - 30 * DAY, now - 90 * DAY).run();
}

// ---------- routes ----------

export const notificationRoutes = new Hono<{ Bindings: Env; Variables: Vars }>();

function sessionUser(c: AppContext) {
  const user = requireUser(c);
  if (c.get("via") !== "session") throw new HttpError(403, "Notifications require a browser session");
  c.header("Cache-Control", "private, no-store");
  return user;
}

async function unreadCount(env: Env, userId: string) {
  const r = await env.DB.prepare(`SELECT count(*) n FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL AND ${canOpen}`).bind(userId).first<{ n: number }>();
  return r?.n ?? 0;
}

type NotificationRow = {
  id: string; workspace_id: string; base_id: string; base_name: string; table_id: string | null; row_id: number | null; comment_id: number | null;
  kind: AppNotification["kind"]; reader_revision: string | null;
  actor_id: string; actor_name: string; record_title: string; excerpt: string; created_at: number; read_at: number | null;
};
const toNotification = (r: NotificationRow): AppNotification => ({
  id: r.id, kind: r.kind, limitedReader: !!r.reader_revision, workspaceId: r.workspace_id, baseId: r.base_id, baseName: r.base_name, tableId: r.table_id, rowId: r.row_id,
  commentId: r.comment_id, actorId: r.actor_id, actorName: r.actor_name, recordTitle: r.record_title, excerpt: r.excerpt,
  createdAt: r.created_at, readAt: r.read_at,
});

notificationRoutes.get("/notifications", async c => {
  const user = sessionUser(c);
  const unreadOnly = c.req.query("unread") === "1";
  const before = c.req.query("before");
  const cursor = before ? Number(before) : null;
  if (cursor !== null && !Number.isSafeInteger(cursor)) throw new HttpError(400, "Invalid cursor");
  const { results } = await c.env.DB.prepare(`SELECT n.*, b.name base_name FROM notifications n JOIN bases b ON b.id = n.base_id
    WHERE n.user_id = ? ${unreadOnly ? "AND n.read_at IS NULL" : ""} ${cursor !== null ? "AND n.created_at < ?" : ""} AND ${canOpen}
    ORDER BY n.created_at DESC, n.id DESC LIMIT ?`)
    .bind(...[user.id, ...(cursor !== null ? [cursor] : []), PAGE + 1]).all<NotificationRow>();
  const page = results.slice(0, PAGE);
  return c.json({
    notifications: page.map(toNotification),
    next: results.length > PAGE ? page[page.length - 1].created_at : null,
    unread: await unreadCount(c.env, user.id),
  });
});

notificationRoutes.get("/notifications/count", async c => {
  const user = sessionUser(c);
  return c.json({ unread: await unreadCount(c.env, user.id) });
});

/** Marks notifications read: given IDs, all of them, or those of one record (opening a record does this). */
notificationRoutes.post("/notifications/read", async c => {
  const user = sessionUser(c);
  const b = await c.req.json<{ ids?: unknown; all?: unknown; baseId?: unknown; tableId?: unknown; rowId?: unknown }>().catch(() => {
    throw new HttpError(400, "Invalid JSON body");
  });
  const now = Date.now();
  if (b.all === true) {
    await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").bind(now, user.id).run();
  } else if (Array.isArray(b.ids)) {
    if (b.ids.length > 200 || b.ids.some(id => typeof id !== "string")) throw new HttpError(400, "Pass up to 200 notification IDs");
    await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (SELECT value FROM json_each(?))")
      .bind(now, user.id, JSON.stringify(b.ids)).run();
  } else if (typeof b.baseId === "string" && typeof b.tableId === "string" && Number.isSafeInteger(b.rowId)) {
    await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND base_id = ? AND table_id = ? AND row_id = ?")
      .bind(now, user.id, b.baseId, b.tableId, b.rowId).run();
  } else {
    throw new HttpError(400, "Pass ids, all or a record");
  }
  return c.json({ unread: await unreadCount(c.env, user.id) });
});

notificationRoutes.get("/notifications/settings", async c => {
  const user = sessionUser(c);
  const row = await c.env.DB.prepare(`SELECT coalesce(s.email_mentions, 1) email_mentions, u.email_verified_at IS NOT NULL verified
    FROM users u LEFT JOIN notification_settings s ON s.user_id = u.id WHERE u.id = ?`).bind(user.id).first<{ email_mentions: number; verified: number }>();
  return c.json({ emailMentions: !!row?.email_mentions, emailAvailable: !!instanceMailer(await resolveAuth(c.env)), emailVerified: !!row?.verified });
});

notificationRoutes.put("/notifications/settings", async c => {
  const user = sessionUser(c);
  const b = await c.req.json<{ emailMentions?: unknown }>().catch(() => {
    throw new HttpError(400, "Invalid JSON body");
  });
  if (typeof b.emailMentions !== "boolean") throw new HttpError(400, "emailMentions must be true or false");
  await c.env.DB.prepare(`INSERT INTO notification_settings (user_id, email_mentions, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET email_mentions = excluded.email_mentions, updated_at = excluded.updated_at`)
    .bind(user.id, b.emailMentions ? 1 : 0, Date.now()).run();
  return c.json({ emailMentions: b.emailMentions });
});
