// The record dialog's side panel: comments with @mentions, and the record's change history.
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Field, RecordComment } from "../../shared/types";
import { displayCell } from "../../shared/cells";
import type { ActivityEntry } from "../../worker/base/activity";
import type { BaseClient } from "./client";
import { formatDate } from "./editors";
import { Avatar, confirmDialog, Spinner } from "../ui";
import { toastError } from "../toast";
import { decodeMentions, encodeMentions } from "./mentions";

const MENTION_OR_URL = /@\[([A-Za-z0-9_]{3,40})\]|https?:\/\/[^\s<>"]+/g;
const COMMENT_LIMIT = 10_000;

type Tab = "comments" | "activity";

export default function RecordPanel({ client, tableId, rowId, revision }: { client: BaseClient; tableId: string; rowId: number; revision?: number }) {
  const [tab, setTab] = useState<Tab>("comments");
  const [total, setTotal] = useState<number | null>(null);
  const ids = useId();
  return (
    <section className="record-panel" aria-label="Comments and activity">
      <div className="record-tabs" role="tablist" aria-label="Record panel">
        {(["comments", "activity"] as const).map(t => (
          <button key={t} type="button" role="tab" id={`${ids}-${t}`} aria-controls={`${ids}-${t}-panel`} aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {t === "comments" ? <>Comments{total ? <span className="record-tab-count">{total}</span> : null}</> : "Activity"}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${ids}-${tab}-panel`} aria-labelledby={`${ids}-${tab}`} className="record-tabpanel">
        {/* Comments stay mounted so their count and draft survive switching tabs. */}
        <div hidden={tab !== "comments"}>
          <Comments key={`${tableId}:${rowId}`} client={client} tableId={tableId} rowId={rowId} onTotal={setTotal} />
        </div>
        {tab === "activity" && <Activity key={`${tableId}:${rowId}`} client={client} tableId={tableId} rowId={rowId} revision={revision} />}
      </div>
    </section>
  );
}

// ---------- comments ----------

function personName(client: BaseClient, id: string, fallback?: string) {
  return client.members.find(m => m.id === id)?.name ?? fallback ?? "Former member";
}

function relativeTime(at: number) {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return formatDate(at, true);
}

/** Text with mention chips and links. Everything else is plain text; nothing is parsed as HTML. */
export function CommentBody({ client, text }: { client: BaseClient; text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_OR_URL)) {
    const at = m.index!;
    if (at > last) parts.push(text.slice(last, at));
    if (m[1]) {
      parts.push(<span key={at} className="mention">@{personName(client, m[1], "someone")}</span>);
      last = at + m[0].length;
    } else {
      // Leave trailing punctuation outside the link.
      const url = m[0].replace(/[.,;:!?)\]]+$/, "");
      parts.push(<a key={at} href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>);
      last = at + url.length;
    }
  }
  if (last < text.length) parts.push(text.slice(last));
  return <div className="comment-body">{parts}</div>;
}

function Comments({ client, tableId, rowId, onTotal }: { client: BaseClient; tableId: string; rowId: number; onTotal: (n: number) => void }) {
  const [comments, setComments] = useState<RecordComment[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<{ thread: number; mention?: { id: string; name: string } } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const load = useCallback(async () => {
    try {
      const page = await client.comments(tableId, rowId);
      if (!alive.current) return;
      setComments(page.comments);
      setNext(page.next);
      onTotal(page.total);
      setError(null);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [client, tableId, rowId, onTotal]);

  useEffect(() => void load(), [load]);
  useEffect(() => client.onComments((t, r) => { if (t === tableId && r === rowId) void load(); }), [client, tableId, rowId, load]);

  const older = async () => {
    if (next === null) return;
    try {
      const page = await client.comments(tableId, rowId, next);
      setComments(c => [...page.comments, ...(c ?? [])]);
      setNext(page.next);
    } catch (e) {
      toastError(e);
    }
  };

  const threads = useMemo(() => {
    const list = comments ?? [];
    const loaded = new Set(list.map(c => c.id));
    const replies = new Map<number, RecordComment[]>();
    const roots: RecordComment[] = [];
    for (const c of list) {
      if (c.parentId !== null && loaded.has(c.parentId)) replies.set(c.parentId, [...(replies.get(c.parentId) ?? []), c]);
      else roots.push(c);
    }
    return roots.map(root => ({ root, replies: replies.get(root.id) ?? [] }));
  }, [comments]);

  const add = async (body: string, parentId: number | null) => {
    await client.addComment(tableId, rowId, body, parentId);
    setReplyTo(null);
    await load();
  };

  if (error && !comments) return <p className="err small" role="alert">{error} <button className="link-btn" onClick={() => void load()}>Try again</button></p>;
  if (!comments) return <div className="center-page"><Spinner /></div>;

  const renderComment = (c: RecordComment, thread: number) => {
    const mine = c.author === client.me.id;
    const name = personName(client, c.author, c.authorName);
    return (
      <article key={c.id} className={"comment" + (c.parentId !== null ? " reply" : "")} aria-label={`Comment by ${name}`}>
        <Avatar name={name} size={24} />
        <div className="comment-main">
          <div className="comment-meta small">
            <strong>{name}</strong>
            <time className="muted" dateTime={new Date(c.createdAt).toISOString()} title={formatDate(c.createdAt, true)}>{relativeTime(c.createdAt)}</time>
            {c.editedAt && !c.deleted && <span className="muted">edited</span>}
          </div>
          {c.deleted ? (
            <p className="muted small comment-deleted">This comment was deleted.</p>
          ) : editing === c.id ? (
            <Composer client={client} initial={c.body} submitLabel="Save" autoFocus onCancel={() => setEditing(null)}
              onSubmit={async body => { await client.editComment(c.id, body); setEditing(null); await load(); }} />
          ) : (
            <CommentBody client={client} text={c.body} />
          )}
          {!c.deleted && editing !== c.id && (
            <div className="comment-actions small">
              <button className="link-btn" onClick={() => setReplyTo({ thread, mention: mine ? undefined : { id: c.author, name } })}>Reply</button>
              {mine && <button className="link-btn" onClick={() => setEditing(c.id)}>Edit</button>}
              {(mine || client.moderator) && (
                <button className="link-btn danger-text" onClick={async () => {
                  if (!confirmDialog("Delete this comment?")) return;
                  try {
                    await client.deleteComment(c.id);
                    await load();
                  } catch (e) {
                    toastError(e);
                  }
                }}>Delete</button>
              )}
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="comments">
      {next !== null && <button className="link-btn small" onClick={() => void older()}>Show earlier comments</button>}
      {!threads.length && <p className="muted small">No comments yet. Mention someone with @ to let them know.</p>}
      {threads.map(({ root, replies }) => (
        <div key={root.id} className="comment-thread">
          {root.parentId !== null && <p className="muted small">Reply to an earlier comment</p>}
          {renderComment(root, root.parentId ?? root.id)}
          {replies.map(r => renderComment(r, root.id))}
          {replyTo?.thread === (root.parentId ?? root.id) && (
            <div className="comment-reply-box">
              <Composer client={client} submitLabel="Reply" autoFocus mention={replyTo.mention}
                onCancel={() => setReplyTo(null)} onSubmit={body => add(body, replyTo.thread)} />
            </div>
          )}
        </div>
      ))}
      <Composer client={client} submitLabel="Comment" placeholder="Add a comment. Type @ to mention someone." onSubmit={body => add(body, null)} />
    </div>
  );
}

// ---------- composer with @mentions ----------

type Person = { id: string; name: string; email: string };

function Composer({ client, initial = "", mention, submitLabel, placeholder, autoFocus, onSubmit, onCancel }: {
  client: BaseClient; initial?: string; mention?: { id: string; name: string }; submitLabel: string; placeholder?: string;
  autoFocus?: boolean; onSubmit: (body: string) => Promise<void>; onCancel?: () => void;
}) {
  const start = useMemo(() => {
    const d = decodeMentions(client.members, initial);
    if (mention && !d.text) {
      d.names.set(mention.name, mention.id);
      d.text = `@${mention.name} `;
    }
    return d;
  }, [client, initial, mention]);
  const [text, setText] = useState(start.text);
  const names = useRef(new Map(start.names));
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!autoFocus) return;
    const el = area.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  // Ask the server who may be mentioned; it applies the base's current access rules.
  useEffect(() => {
    if (query === null) return;
    let live = true;
    const timer = window.setTimeout(() => {
      client.mentionable(query).then(r => {
        if (!live) return;
        setPeople(r.people);
        setActive(0);
      }, () => live && setPeople([]));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [client, query]);

  const findQuery = () => {
    const el = area.current;
    if (!el || el.selectionStart !== el.selectionEnd) return setQuery(null);
    const m = /(?:^|\s)@([^\s@]{0,30})$/.exec(el.value.slice(0, el.selectionStart));
    setQuery(m ? m[1] : null);
  };

  const pick = (p: Person) => {
    const el = area.current;
    if (!el) return;
    const caret = el.selectionStart;
    const before = el.value.slice(0, caret).replace(/@([^\s@]{0,30})$/, `@${p.name} `);
    const value = before + el.value.slice(caret);
    names.current.set(p.name, p.id);
    setText(value);
    setQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  };

  const submit = async () => {
    const body = encodeMentions(text, names.current).trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await onSubmit(body);
      setText("");
      names.current = new Map();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const open = query !== null && people.length > 0;
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive(i => (i + (e.key === "ArrowDown" ? 1 : people.length - 1)) % people.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(people[active]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setQuery(null);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape" && onCancel) {
      e.stopPropagation();
      onCancel();
    }
  };

  return (
    <div className="comment-composer">
      <textarea
        ref={area}
        className="input"
        rows={2}
        value={text}
        maxLength={COMMENT_LIMIT}
        placeholder={placeholder}
        aria-label={submitLabel === "Comment" ? "New comment" : submitLabel}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={busy}
        onChange={e => { setText(e.target.value); findQuery(); }}
        onKeyUp={e => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) findQuery(); }}
        onClick={findQuery}
        onBlur={() => window.setTimeout(() => setQuery(null), 150)}
        onKeyDown={onKeyDown}
      />
      {open && (
        // data-combobox-popup keeps Escape from closing the record dialog while the list is open.
        <ul className="mention-list" role="listbox" id={listId} data-combobox-popup aria-label="People to mention">
          {people.map((p, i) => (
            <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={i === active ? "active" : ""}
              onMouseDown={e => { e.preventDefault(); pick(p); }} onMouseEnter={() => setActive(i)}>
              <Avatar name={p.name} size={20} /> <span>{p.name}</span> <span className="muted small">{p.email}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="row comment-composer-foot">
        <span className="muted small grow">{text.length > COMMENT_LIMIT - 500 ? `${(COMMENT_LIMIT - text.length).toLocaleString()} characters left` : "Ctrl+Enter to send"}</span>
        {onCancel && <button type="button" className="btn btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void submit()} disabled={busy || !text.trim()}>{busy ? "Sending..." : submitLabel}</button>
      </div>
    </div>
  );
}

// ---------- activity ----------

function actorLabel(client: BaseClient, e: ActivityEntry) {
  const name = personName(client, e.actor, e.actorName || "Someone");
  switch (e.source) {
    case "undo": return `${name} (undo)`;
    case "bulk": return `${name} (bulk update)`;
    case "import": return `${name} (import)`;
    case "automation": return e.actorName.startsWith("Automation") ? e.actorName : `Automation: ${e.actorName}`;
    case "ai": return "AI";
    case "service": return `Service account: ${e.actorName}`;
    case "form": return "Form submission";
    case "system": return "System";
    default: return name;
  }
}

/** Activity values are bounded copies: link titles, file names, clipped text, or markers for large values. */
export function activityValue(client: BaseClient, field: Field, v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as { items?: unknown[]; more?: number; truncated?: boolean };
    if (o.truncated) return "a large value";
    if (Array.isArray(o.items)) return `${activityValue(client, field, o.items)} and ${o.more ?? 0} more`;
  }
  if (field.type === "link" && Array.isArray(v)) return v.map(x => (x as { t?: string }).t || "Unnamed record").join(", ");
  if (field.type === "attachment" && Array.isArray(v)) return v.map(x => (x as { name?: string }).name || "File").join(", ");
  if (field.type === "checkbox") return v ? "checked" : "unchecked";
  if (field.type === "date") return formatDate(v, !!field.options.includeTime);
  return displayCell(field, v, { userName: id => personName(client, id, "someone") });
}

function Change({ client, fieldId, from, to }: { client: BaseClient; fieldId: string; from: unknown; to: unknown }) {
  const field = client.schema.fields.find(f => f.id === fieldId);
  if (!field) return <li className="muted">Deleted field changed</li>;
  const before = activityValue(client, field, from);
  const after = activityValue(client, field, to);
  return (
    <li>
      <span className="activity-field">{field.name}</span>{" "}
      {before ? <del className="activity-old">{before}</del> : <span className="muted">empty</span>}
      <span aria-hidden="true"> → </span><span className="visually-hidden"> changed to </span>
      {after ? <ins className="activity-new">{after}</ins> : <span className="muted">empty</span>}
    </li>
  );
}

const KIND_TEXT = { create: "created this record", restore: "restored this record", delete: "deleted this record", update: "changed" } as const;

function Activity({ client, tableId, rowId, revision }: { client: BaseClient; tableId: string; rowId: number; revision?: number }) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Refetch whenever the record's revision moves, whoever made the change.
  useEffect(() => {
    let live = true;
    client.activity(tableId, rowId).then(page => {
      if (!live) return;
      setEntries(page.entries);
      setNext(page.next);
      setError(null);
    }, e => live && setError(e instanceof Error ? e.message : String(e)));
    return () => void (live = false);
  }, [client, tableId, rowId, revision]);

  const older = async () => {
    if (next === null) return;
    try {
      const page = await client.activity(tableId, rowId, next);
      setEntries(list => [...(list ?? []), ...page.entries]);
      setNext(page.next);
    } catch (e) {
      toastError(e);
    }
  };

  if (error && !entries) return <p className="err small" role="alert">{error}</p>;
  if (!entries) return <div className="center-page"><Spinner /></div>;
  return (
    <ol className="activity-list">
      {entries.map(e => {
        const changes = Object.entries(e.fields ?? {});
        const label = actorLabel(client, e);
        return (
          <li key={e.id} className="activity-entry">
            <div className="small">
              <strong>{label}</strong> {KIND_TEXT[e.kind]}
              {e.kind === "update" && ` ${changes.length === 1 ? "1 field" : `${changes.length} fields`}`}
              {" "}<time className="muted" dateTime={new Date(e.at).toISOString()} title={formatDate(e.at, true)}>{relativeTime(e.at)}</time>
            </div>
            {changes.length > 0 && (
              <ul className="activity-changes small">
                {changes.map(([fieldId, c]) => <Fragment key={fieldId}><Change client={client} fieldId={fieldId} from={c.from} to={c.to} /></Fragment>)}
              </ul>
            )}
          </li>
        );
      })}
      <li className="muted small activity-end">
        {next !== null ? <button className="link-btn" onClick={() => void older()}>Show earlier activity</button>
          : "Changes are kept for 90 days. Earlier changes, and changes made before activity tracking was added, are not shown."}
      </li>
    </ol>
  );
}
