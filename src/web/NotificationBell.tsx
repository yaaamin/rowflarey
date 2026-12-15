// The notification bell: unread count, the latest notifications, and a way to each mentioned record.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import type { AppNotification } from "../shared/types";
import { Avatar, Icon, Popover, Spinner } from "./ui";
import { toastError } from "./toast";
import { listNotifications, markRead, relativeTime, useUnreadCount } from "./notifications";

export function NotificationBell({ className }: { className?: string }) {
  const unread = useUnreadCount();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const label = unread ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <>
      <button ref={button} type="button" className={"icon-btn notif-bell " + (className ?? "")} aria-label={label} title={label}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="bell" />
        {unread > 0 && <span className="notif-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <Popover anchor={button.current} onClose={close} width={380} align="end" className="notif-popover">
          <NotificationList onDone={close} />
        </Popover>
      )}
    </>
  );
}

function NotificationList({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const unread = useUnreadCount();
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: number) => {
    try {
      const page = await listNotifications(before);
      setItems(list => (before ? [...(list ?? []), ...page.notifications] : page.notifications));
      setNext(page.next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const open = (n: AppNotification) => {
    if (!n.readAt) void markRead({ ids: [n.id] }).catch(() => undefined);
    onDone();
    void navigate({ to: "/base/$baseId/$tableId", params: { baseId: n.baseId, tableId: n.tableId }, search: { record: n.rowId } });
  };

  const readAll = async () => {
    try {
      await markRead({ all: true });
      setItems(list => list?.map(n => (n.readAt ? n : { ...n, readAt: Date.now() })) ?? null);
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="notif-panel" role="dialog" aria-label="Notifications">
      <div className="row notif-head">
        <strong className="grow">Notifications</strong>
        <button type="button" className="link-btn small" disabled={!unread} onClick={() => void readAll()}>Mark all read</button>
      </div>
      {error && !items && <p className="err small" role="alert">{error} <button className="link-btn" onClick={() => void load()}>Try again</button></p>}
      {!items && !error && <div className="center-page"><Spinner /></div>}
      {items && !items.length && <p className="muted small notif-empty">No notifications yet. You'll see mentions from record comments here.</p>}
      {items && items.length > 0 && (
        <ul className="notif-list">
          {items.map(n => (
            <li key={n.id}>
              <button type="button" className={"notif-item" + (n.readAt ? "" : " unread")} onClick={() => open(n)}>
                <Avatar name={n.actorName} size={28} />
                <span className="notif-text">
                  <span><strong>{n.actorName}</strong> mentioned you on <strong>{n.recordTitle}</strong></span>
                  {n.excerpt && <span className="notif-excerpt">{n.excerpt}</span>}
                  <span className="muted small">{n.baseName} · {relativeTime(n.createdAt)}</span>
                </span>
                {!n.readAt && <span className="notif-dot" aria-label="Unread" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      {next !== null && <button type="button" className="link-btn small" onClick={() => void load(next)}>Show older</button>}
      <div className="notif-foot small">
        <Link to="/settings/$tab" params={{ tab: "account" }} hash="notifications" onClick={onDone}>Notification settings</Link>
      </div>
    </div>
  );
}
