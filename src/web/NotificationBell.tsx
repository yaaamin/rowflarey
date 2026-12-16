// The notification bell: unread count, the latest notifications, and a way to each mentioned record.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast as notify, Toaster } from "sonner";
import { Link, useNavigate } from "@tanstack/react-router";
import type { AppNotification } from "../shared/types";
import { Avatar, DialogPresence, Icon, Modal, Popover, Spinner } from "./ui";
import { get } from "./api";
import { toastError } from "./toast";
import { listNotifications, listUnreadNotifications, markRead, relativeTime, useUnreadCount } from "./notifications";

export function NotificationBell({ className }: { className?: string }) {
  const unread = useUnreadCount();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const label = unread ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <>
      <NotificationToasts />
      <button ref={button} type="button" className={"icon-btn notif-bell " + (className ?? "")} aria-label={label} title={label}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="bell" />
        {unread > 0 && <span className="notif-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
      </button>
      <DialogPresence>{open && (
        <Popover anchor={button.current} onClose={close} width={380} align="end" className="notif-popover">
          <NotificationList onDone={close} />
        </Popover>
      )}</DialogPresence>
    </>
  );
}

const focused = () => document.visibilityState === "visible" && document.hasFocus();

function useOpenNotification() {
  const navigate = useNavigate();
  return useCallback((n: AppNotification, markAsRead = true) => {
    notify.dismiss(n.id);
    if (markAsRead && !n.readAt) void markRead({ ids: [n.id] }).catch(() => undefined);
    if (n.limitedReader) return;
    if (!n.tableId || n.rowId === null) {
      void navigate({ to: "/base/$baseId", params: { baseId: n.baseId } });
      return;
    }
    void navigate({ to: "/base/$baseId/$tableId", params: { baseId: n.baseId, tableId: n.tableId }, search: { record: n.rowId } });
  }, [navigate]);
}

function NotificationToast({ item, onOpen }: { item: AppNotification; onOpen: () => void }) {
  return (
    <div className="notif-toast">
      <button type="button" className="notif-item" onClick={onOpen}>
        <Avatar name={item.actorName} size={32} />
        <span className="notif-text">
          <span className="notif-toast-meta muted small">
            <span className="notif-dot" aria-label="Unread" />
            <span>{item.baseName}</span> · {relativeTime(item.createdAt)}
          </span>
          <span className="notif-toast-text">
            {item.kind === "automation" ? <strong>{item.recordTitle}</strong> : <><strong>{item.actorName}</strong> mentioned you on <strong>{item.recordTitle}</strong></>}
            {item.excerpt && <span className="notif-excerpt">{"\n"}{item.excerpt}</span>}
          </span>
        </span>
      </button>
      <button type="button" className="icon-btn" aria-label="Dismiss notification" onClick={() => notify.dismiss(item.id)}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export function NotificationToasts() {
  const open = useOpenNotification();
  const unread = useUnreadCount();
  const previous = useRef(unread);
  const since = useRef(Date.now());
  const shown = useRef(new Set<string>());

  useEffect(() => {
    const clear = () => {
      since.current = Infinity;
      notify.dismiss();
      shown.current.clear();
    };
    const sync = () => {
      if (!focused()) clear();
      else if (!Number.isFinite(since.current)) since.current = Date.now();
    };
    since.current = focused() ? Date.now() : Infinity;
    window.addEventListener("blur", clear);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      clear();
    };
  }, []);

  useEffect(() => {
    const increased = unread > previous.current;
    previous.current = unread;
    if (!increased || !focused()) return;
    let live = true;
    void listUnreadNotifications().then(({ notifications }) => {
      if (!live || !focused()) return;
      for (const n of notifications.reverse()) {
        if (n.readAt || n.createdAt < since.current || shown.current.has(n.id)) continue;
        shown.current.add(n.id);
        notify.custom(() => <NotificationToast item={n} onOpen={() => open(n)} />, { id: n.id });
      }
    }).catch(() => undefined);
    return () => { live = false; };
  }, [unread, open]);

  return createPortal(<Toaster position="bottom-right" duration={6000} toastOptions={{ style: { width: "100%" } }} />, document.body);
}

function NotificationDetails({ item, onClose, onOpen }: { item: AppNotification; onClose: () => void; onOpen: () => void }) {
  const mention = item.kind === "mention";
  const [message, setMessage] = useState<string | null>(mention ? null : item.excerpt);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!mention) return;
    if (item.limitedReader || !item.tableId || item.rowId === null || item.commentId === null) {
      setUnavailable(true);
      return;
    }
    let live = true;
    const path = `/api/bases/${item.baseId}/records/${item.tableId}/${item.rowId}/comments/${item.commentId}`;
    void get<{ message: string }>(path).then(
      result => { if (live) setMessage(result.message); },
      () => { if (live) setUnavailable(true); },
    );
    return () => { live = false; };
  }, [item, mention]);

  return (
    <Modal title="Notification details" width={600} onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose}>Close</button>
      {!item.limitedReader && <button type="button" className="btn btn-primary" onClick={onOpen}>
        {item.tableId && item.rowId !== null ? "Open record" : "Open base"}
      </button>}
    </>}>
      <div className="row">
        <Avatar name={item.actorName} size={34} />
        <div className="notif-text">
          <strong>{mention ? `${item.actorName} mentioned you` : `Automation: ${item.actorName}`}</strong>
          <span className="muted small">{item.baseName} · {new Date(item.createdAt).toLocaleString()}</span>
        </div>
      </div>
      <h3 className="notif-detail-title">{item.recordTitle}</h3>
      {unavailable && <p className="muted small" role="status">The full comment is unavailable.</p>}
      {message === null && !unavailable ? <Spinner /> : <div className="notif-message">{message ?? item.excerpt}</div>}
    </Modal>
  );
}

export function NotificationList({ showAll = false, onDone }: { showAll?: boolean; onDone?: () => void }) {
  const [selected, setSelected] = useState<AppNotification | null>(null);
  const [loading, setLoading] = useState(false);
  const open = useOpenNotification();
  const unread = useUnreadCount();
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: number) => {
    setLoading(true);
    try {
      const page = await listNotifications(before);
      setItems(list => (before ? [...(list ?? []), ...page.notifications] : page.notifications));
      setNext(page.next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const select = (item: AppNotification) => {
    if (!showAll) {
      onDone?.();
      open(item);
      return;
    }
    notify.dismiss(item.id);
    setSelected(item);
    if (!item.readAt) {
      void markRead({ ids: [item.id] }).then(() => {
        const readAt = Date.now();
        setItems(list => list?.map(n => n.id === item.id ? { ...n, readAt } : n) ?? null);
      }).catch(toastError);
    }
  };

  const readAll = async () => {
    try {
      await markRead({ all: true });
      setItems(list => list?.map(n => (n.readAt ? n : { ...n, readAt: Date.now() })) ?? null);
    } catch (e) {
      toastError(e);
    }
  };

  const heading = (
    <div className="row">
      {showAll ? <h1 className="grow">All notifications</h1> : <strong className="grow">Notifications</strong>}
      <button type="button" className="btn btn-sm" disabled={!unread} onClick={() => void readAll()}>Mark all read</button>
    </div>
  );
  const visible = showAll ? items : items?.slice(0, 20);
  const list = (
    <>
      {error && <p className="err small" role="alert">{error} <button className="link-btn" disabled={loading} onClick={() => void load(next ?? undefined)}>Try again</button></p>}
      {!items && !error && <div className="center-page"><Spinner /></div>}
      {items && !items.length && <p className="muted small notif-empty">No notifications yet. You'll see comment mentions and automation messages here.</p>}
      {visible && visible.length > 0 && (
        <ul className="notif-list">
          {visible.map(n => (
            <li key={n.id}>
              <button type="button" className={"notif-item" + (n.readAt ? "" : " unread")} onClick={() => select(n)}>
                <Avatar name={n.actorName} size={28} />
                <span className="notif-text">
                  {n.kind === "automation" ? <>
                    <strong>{n.recordTitle}</strong>
                    {n.excerpt && <span className="notif-excerpt" style={{ whiteSpace: "pre-wrap" }}>{n.excerpt}</span>}
                    <span className="muted small">Automation: {n.actorName}</span>
                  </> : <>
                    <span><strong>{n.actorName}</strong> mentioned you on <strong>{n.recordTitle}</strong></span>
                    {n.excerpt && <span className="notif-excerpt">{n.excerpt}</span>}
                  </>}
                  <span className="muted small">{n.baseName} · {relativeTime(n.createdAt)}</span>
                </span>
                {!n.readAt && <span className="notif-dot" aria-label="Unread" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      {showAll && next !== null && !error && (
        <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(next)}>{loading ? "Loading..." : "Show older"}</button>
      )}
    </>
  );
  const settings = <Link to="/settings/$tab" params={{ tab: "account" }} hash="notifications" onClick={onDone}>Notification settings</Link>;
  if (showAll) return (
    <main className="notif-page">
      {heading}
      <div className="notif-history">{list}</div>
      {settings}
      <DialogPresence>{selected && <NotificationDetails key={selected.id} item={selected} onClose={() => setSelected(null)} onOpen={() => {
        setSelected(null);
        open(selected, false);
      }} />}</DialogPresence>
    </main>
  );
  return (
    <div className="notif-panel" role="dialog" aria-label="Notifications">
      <div className="notif-head">{heading}</div>
      {list}
      <div className="row notif-foot small">
        <Link to="/notifications" onClick={onDone}>Show all notifications</Link>
        {settings}
      </div>
    </div>
  );
}
