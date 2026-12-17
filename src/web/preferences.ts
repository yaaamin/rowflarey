import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";

// Keep display preferences out of view.config, which is saved as a whole.
const memory = new Map<string, string>();
const event = "rowflare-preference";
function subscribe(notify: () => void) {
  window.addEventListener(event, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(event, notify);
    window.removeEventListener("storage", notify);
  };
}

export function usePreference(scope: string, fallback: string) {
  const key = `rf:display:${scope}`;
  const value = useSyncExternalStore(subscribe, () => {
    try { return memory.get(key) ?? localStorage.getItem(key) ?? fallback; }
    catch { return memory.get(key) ?? fallback; }
  });
  return [value, (next: string) => {
    try { localStorage.setItem(key, next); memory.delete(key); }
    catch { memory.set(key, next); }
    window.dispatchEvent(new Event(event));
  }] as const;
}

export function useMedia(query: string) {
  const media = useMemo(() => window.matchMedia(query), [query]);
  return useSyncExternalStore(useMemo(() => (notify: () => void) => {
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  }, [media]), () => media.matches);
}

// The last signed-in person's theme choice on this device, for pages without an account:
// sign-in, sign-up, invites, password reset. Without one, the system setting applies.
const DEVICE_THEME = "rf:display:device-theme";

/** Applies the device's remembered theme, or leaves the system setting in charge. */
export function applyDeviceTheme() {
  let choice: string | null = null;
  try { choice = localStorage.getItem(DEVICE_THEME); } catch { /* storage unavailable */ }
  if (choice === "light" || choice === "dark") document.documentElement.dataset.theme = choice;
  else delete document.documentElement.dataset.theme;
  window.dispatchEvent(new Event(event));
}

export function useAppearance(userId?: string) {
  const [choice, setChoice] = usePreference(`${userId}:theme`, "system");
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const theme = choice === "light" || choice === "dark" ? choice : systemDark ? "dark" : "light";
  useLayoutEffect(() => {
    if (!userId) return;
    try { localStorage.setItem(DEVICE_THEME, choice); } catch { /* storage unavailable */ }
  }, [choice, userId]);
  useLayoutEffect(() => {
    if (!userId) return;
    document.documentElement.dataset.theme = theme;
    window.dispatchEvent(new Event(event));
    return applyDeviceTheme;
  }, [theme, userId]);
  return { choice, setChoice };
}

// Canvas renderers need concrete colors after the root CSS tokens change.
export function usePalette<T>(read: () => T) {
  const theme = useSyncExternalStore(subscribe, () => document.documentElement.dataset.theme);
  return useMemo(read, [read, theme]);
}
