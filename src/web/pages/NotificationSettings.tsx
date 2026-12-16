// Settings, Account, Notifications: whether mentions also arrive by email.
import { useEffect, useState } from "react";
import { api, get } from "../api";
import type { NotificationSettings as Settings } from "../notifications";
import { Checkbox } from "../ui";
import { toastError } from "../toast";

export function NotificationSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    get<Settings>("/api/notifications/settings").then(setSettings, e => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const toggle = async (emailMentions: boolean) => {
    if (!settings) return;
    setSaving(true);
    try {
      await api("PUT", "/api/notifications/settings", { emailMentions });
      setSettings({ ...settings, emailMentions });
    } catch (e) {
      toastError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="card section" id="notifications" aria-labelledby="notifications-title">
      <h2 id="notifications-title">Notifications</h2>
      <p className="muted small">When someone mentions you in a record comment, it always appears under the bell in the app.</p>
      {error && <p className="err small" role="alert">{error}</p>}
      {settings && (
        <>
          <label className="row" style={{ gap: 8 }}>
            <Checkbox checked={settings.emailMentions} disabled={saving || !settings.emailAvailable}
              onCheckedChange={checked => void toggle(checked)} />
            Also email me when someone mentions me
          </label>
          {!settings.emailAvailable && <p className="muted small">This instance has no email set up, so notifications stay in the app.</p>}
          {settings.emailAvailable && !settings.emailVerified && <p className="muted small">Confirm your email address to receive these emails.</p>}
        </>
      )}
    </section>
  );
}
