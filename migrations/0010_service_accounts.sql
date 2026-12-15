CREATE TABLE IF NOT EXISTS service_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  base_id TEXT NOT NULL REFERENCES bases(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('read', 'write')),
  credential_id TEXT NOT NULL UNIQUE,
  token_hash TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK ((token_hash IS NULL) = (revoked_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS service_workspace ON service_accounts(workspace_id, base_id);

-- Keep the grant history after a base or credential disappears.
CREATE TABLE IF NOT EXISTS service_events (
  id INTEGER PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'rotate', 'revoke')),
  base_id TEXT NOT NULL,
  level TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS service_history ON service_events(workspace_id, id);
