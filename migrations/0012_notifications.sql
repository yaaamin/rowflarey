-- In-app notifications for record comment mentions. Rows go with the recipient's membership,
-- the base and the workspace. Text is a short excerpt, empty for restricted and policy bases.
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  base_id TEXT NOT NULL REFERENCES bases(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL,
  row_id INTEGER NOT NULL,
  comment_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mention')),
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  record_title TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  emailed_at INTEGER,
  UNIQUE (base_id, comment_id, user_id, kind),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_notifications_inbox ON notifications(user_id, read_at, created_at);
CREATE INDEX IF NOT EXISTS ix_notifications_record ON notifications(user_id, base_id, table_id, row_id);
CREATE INDEX IF NOT EXISTS ix_notifications_age ON notifications(created_at);

-- Per-person delivery choices. A missing row means email for mentions is on.
CREATE TABLE IF NOT EXISTS notification_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_mentions INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
