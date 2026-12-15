CREATE TABLE IF NOT EXISTS oidc_links (
  issuer TEXT NOT NULL, subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (issuer, subject), UNIQUE (issuer, user_id)
);
CREATE TABLE IF NOT EXISTS strong_sessions (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, verified_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strong_tokens (
  token_id TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
  provider TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS enterprise_policies (
  base_id TEXT PRIMARY KEY REFERENCES bases(id) ON DELETE CASCADE,
  revision TEXT NOT NULL, policy TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS private_bases AS
  SELECT base_id FROM restricted_bases UNION SELECT base_id FROM enterprise_policies;
CREATE TABLE IF NOT EXISTS enterprise_members (
  base_id TEXT NOT NULL REFERENCES enterprise_policies(base_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, group_id TEXT NOT NULL,
  PRIMARY KEY (base_id, user_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS enterprise_events (
  id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
  base_id TEXT, occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_enterprise_events ON enterprise_events(base_id, occurred_at);
