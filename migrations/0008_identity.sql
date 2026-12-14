CREATE TABLE IF NOT EXISTS suspended_accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  suspended_at INTEGER NOT NULL
);

-- Audit history survives account, session and workspace deletion.
CREATE TABLE IF NOT EXISTS instance_access_audit (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  workspace_id TEXT,
  action TEXT NOT NULL,
  prior_role TEXT,
  new_role TEXT,
  reason TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS access_audit_time ON instance_access_audit(changed_at DESC);

-- Only the session that supplied fresh proof receives temporary authority.
CREATE TABLE IF NOT EXISTS workspace_grants (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  audit_id TEXT NOT NULL REFERENCES instance_access_audit(id),
  role TEXT NOT NULL CHECK(role IN ('viewer','editor','owner')),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS grants_workspace ON workspace_grants(workspace_id);

CREATE VIEW IF NOT EXISTS live_workspace_grants AS
SELECT g.session_id, g.workspace_id, s.user_id, g.role, g.expires_at
FROM workspace_grants g JOIN sessions s ON s.id = g.session_id
JOIN instance_admins a ON a.user_id = s.user_id
WHERE g.expires_at > unixepoch('subsec') * 1000 AND s.expires_at > unixepoch('subsec') * 1000
  AND NOT EXISTS (SELECT 1 FROM suspended_accounts x WHERE x.user_id = s.user_id);
