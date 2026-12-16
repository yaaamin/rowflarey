-- Keep existing mentions and allow automation deliveries without a record or comment.
CREATE TABLE notifications_next (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  base_id TEXT NOT NULL REFERENCES bases(id) ON DELETE CASCADE,
  table_id TEXT,
  row_id INTEGER,
  comment_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('mention', 'automation')),
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  record_title TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  emailed_at INTEGER,
  delivery_id TEXT,
  reader_revision TEXT,
  UNIQUE (base_id, comment_id, user_id, kind),
  UNIQUE (base_id, delivery_id, user_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE
);
INSERT INTO notifications_next (id,user_id,workspace_id,base_id,table_id,row_id,comment_id,kind,actor_id,actor_name,record_title,excerpt,created_at,read_at,emailed_at)
SELECT id,user_id,workspace_id,base_id,table_id,row_id,comment_id,kind,actor_id,actor_name,record_title,excerpt,created_at,read_at,emailed_at FROM notifications;
DROP TABLE notifications;
ALTER TABLE notifications_next RENAME TO notifications;
CREATE INDEX ix_notifications_inbox ON notifications(user_id, read_at, created_at);
CREATE INDEX ix_notifications_record ON notifications(user_id, base_id, table_id, row_id);
CREATE INDEX ix_notifications_age ON notifications(created_at);
