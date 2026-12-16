CREATE TABLE IF NOT EXISTS instance_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision TEXT NOT NULL,
  secret_enc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS instance_auth_drafts (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  revision TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  mail_hash TEXT NOT NULL,
  oidc_verified INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS instance_auth_audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  methods TEXT NOT NULL
);
