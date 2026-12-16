import type { RecordComment } from "../../shared/types";

export const COMMENT_LIMIT = 10_000;
const PAGE = 100;
/** Mentions are written as @[userId] in the body. The server records only those the caller may mention. */
export const MENTION = /@\[([A-Za-z0-9_]{3,40})\]/g;

export type CommentOp =
  | { op: "add"; tableId: string; rowId: number; parentId?: number | null; body: string }
  | { op: "edit"; id: number; body: string }
  | { op: "delete"; id: number };

export class CommentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** User IDs written as mentions in a comment body, in order, without repeats. */
export function mentionsIn(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map(m => m[1]))];
}

function cleanBody(body: unknown) {
  if (typeof body !== "string") throw new CommentError("Write a comment");
  const text = body.replace(/\r\n?/g, "\n").trim();
  if (!text) throw new CommentError("Write a comment");
  if (text.length > COMMENT_LIMIT) throw new CommentError(`Comments can be up to ${COMMENT_LIMIT.toLocaleString("en-US")} characters`);
  return text;
}

type StoredComment = {
  id: number; table_id: string; row_id: number; parent_id: number | null; author: string; author_name: string;
  body: string; mentions: string; created_at: number; edited_at: number | null; deleted_at: number | null;
};

const toComment = (r: StoredComment): RecordComment => ({
  id: r.id, tableId: r.table_id, rowId: r.row_id, parentId: r.parent_id, author: r.author, authorName: r.author_name,
  // A deleted comment keeps its place in the thread without its text.
  body: r.deleted_at ? "" : r.body, mentions: r.deleted_at ? [] : JSON.parse(r.mentions), createdAt: r.created_at,
  editedAt: r.edited_at, deleted: !!r.deleted_at,
});

export interface CommentChange {
  comment: RecordComment;
  /** The record's primary field text, for notifications. */
  recordTitle: string;
  /** People to notify: mentions this change added, without the author. */
  mentioned: string[];
}

export class RecordComments {
  constructor(private sql: SqlStorage, private recordExists: (tableId: string, rowId: number) => boolean) {}

  private get(id: number): StoredComment {
    const row = this.sql.exec("SELECT * FROM _comments WHERE id=?", id).toArray()[0] as StoredComment | undefined;
    if (!row) throw new CommentError("Comment not found", 404);
    return row;
  }

  detail(tableId: string, rowId: number, id: number): RecordComment {
    const row = this.get(id);
    if (row.table_id !== tableId || row.row_id !== rowId || row.deleted_at || !this.recordExists(tableId, rowId)) {
      throw new CommentError("Comment not found", 404);
    }
    return toComment(row);
  }

  /** Newest page first; pass `next` as `before` for older comments. Each page is returned oldest first. */
  list(tableId: string, rowId: number, before?: number): { comments: RecordComment[]; next: number | null; total: number } {
    const rows = this.sql.exec(`SELECT * FROM _comments WHERE table_id=? AND row_id=? ${before ? "AND id<?" : ""} ORDER BY id DESC LIMIT ?`,
      ...(before ? [tableId, rowId, before, PAGE + 1] : [tableId, rowId, PAGE + 1])).toArray() as StoredComment[];
    const page = rows.slice(0, PAGE);
    const total = Number(this.sql.exec("SELECT count(*) n FROM _comments WHERE table_id=? AND row_id=? AND deleted_at IS NULL", tableId, rowId).one().n);
    return { comments: page.reverse().map(toComment), next: rows.length > PAGE ? page[0].id : null, total };
  }

  /**
   * Applies one change. `allowed` lists the user IDs the caller may mention (checked against D1 by the Worker);
   * other mention tokens stay in the text but are not recorded. `moderator` may delete anyone's comment.
   */
  apply(actor: { userId: string; name: string }, op: CommentOp, allowed: ReadonlySet<string>, moderator: boolean, now = Date.now()): Omit<CommentChange, "recordTitle"> {
    const mentionsOf = (body: string) => mentionsIn(body).filter(id => allowed.has(id));
    const notify = (ids: string[]) => ids.filter(id => id !== actor.userId);
    switch (op.op) {
      case "add": {
        if (!Number.isSafeInteger(op.rowId) || !this.recordExists(op.tableId, op.rowId)) throw new CommentError("Record not found", 404);
        const body = cleanBody(op.body);
        let parent: number | null = null;
        if (op.parentId !== undefined && op.parentId !== null) {
          const p = this.get(Number(op.parentId));
          if (p.table_id !== op.tableId || p.row_id !== op.rowId) throw new CommentError("Comment not found", 404);
          // Threads are one level deep: a reply to a reply joins its thread.
          parent = p.parent_id ?? p.id;
        }
        const mentions = mentionsOf(body);
        const id = Number(this.sql.exec(`INSERT INTO _comments (table_id,row_id,parent_id,author,author_name,body,mentions,created_at)
          VALUES (?,?,?,?,?,?,?,?) RETURNING id`, op.tableId, op.rowId, parent, actor.userId, actor.name, body, JSON.stringify(mentions), now).one().id);
        return { comment: toComment(this.get(id)), mentioned: notify(mentions) };
      }
      case "edit": {
        const c = this.get(Number(op.id));
        if (c.deleted_at) throw new CommentError("Comment not found", 404);
        if (c.author !== actor.userId) throw new CommentError("Only the author can edit a comment", 403);
        const body = cleanBody(op.body);
        const before = new Set<string>(JSON.parse(c.mentions));
        const mentions = mentionsOf(body);
        if (body === c.body) return { comment: toComment(c), mentioned: [] };
        this.sql.exec("UPDATE _comments SET body=?, mentions=?, edited_at=? WHERE id=?", body, JSON.stringify(mentions), now, c.id);
        return { comment: toComment(this.get(c.id)), mentioned: notify(mentions.filter(id => !before.has(id))) };
      }
      case "delete": {
        const c = this.get(Number(op.id));
        if (c.author !== actor.userId && !moderator) throw new CommentError("Only the author or a base admin can delete a comment", 403);
        if (!c.deleted_at) this.sql.exec("UPDATE _comments SET deleted_at=?, body='', mentions='[]' WHERE id=?", now, c.id);
        return { comment: toComment(this.get(c.id)), mentioned: [] };
      }
      default:
        throw new CommentError("Unknown comment operation");
    }
  }
}
