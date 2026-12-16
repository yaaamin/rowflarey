// The signed-in person's unread notification count, shared by every bell on the page. It refreshes every
// minute, when the window regains focus, and when an open base pushes a notification.
import { useSyncExternalStore } from "react";
import { get, post } from "./api";
import type { AppNotification } from "../shared/types";

const POLL_MS = 60_000;
let unread = 0;
let timer: number | undefined;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(n: number) {
  if (n === unread) return;
  unread = n;
  for (const l of listeners) l();
}

/** Fetches the unread count now; concurrent calls share one request. Errors keep the last count. */
export function refreshUnread(): Promise<void> {
  inflight ??= get<{ unread: number }>("/api/notifications/count")
    .then(r => set(r.unread), () => undefined)
    .finally(() => { inflight = null; });
  return inflight;
}

const onFocus = () => void refreshUnread();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshUnread();
    timer = window.setInterval(() => void refreshUnread(), POLL_MS);
    window.addEventListener("focus", onFocus);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    }
  };
}

export function useUnreadCount(): number {
  return useSyncExternalStore(subscribe, () => unread);
}

export interface NotificationPage {
  notifications: AppNotification[];
  next: number | null;
  unread: number;
}

/** Toast previews must not overwrite a newer unread count. */
export function listUnreadNotifications() {
  return get<NotificationPage>("/api/notifications?unread=1");
}

export async function listNotifications(before?: number): Promise<NotificationPage> {
  const page = await get<NotificationPage>(`/api/notifications${before ? `?before=${before}` : ""}`);
  set(page.unread);
  return page;
}

export async function markRead(body: { ids: string[] } | { all: true } | { baseId: string; tableId: string; rowId: number }) {
  const r = await post<{ unread: number }>("/api/notifications/read", body);
  set(r.unread);
}

export interface NotificationSettings {
  emailMentions: boolean;
  emailAvailable: boolean;
  emailVerified: boolean;
}

/** The last known unread count, without subscribing. */
export const currentUnread = () => unread;

/** "just now", "5 min ago", "3 h ago", then the date. */
export function relativeTime(at: number, now = Date.now()) {
  const s = Math.round((now - at) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
