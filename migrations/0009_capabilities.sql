-- External Wrangler migrations and the runtime installer may both run this file.
CREATE TABLE IF NOT EXISTS role_upgrades (version INTEGER PRIMARY KEY);
UPDATE members SET role = 'creator' WHERE role = 'editor' AND NOT EXISTS (SELECT 1 FROM role_upgrades WHERE version = 1);
UPDATE invites SET role = 'creator' WHERE role = 'editor' AND NOT EXISTS (SELECT 1 FROM role_upgrades WHERE version = 1);
INSERT OR IGNORE INTO role_upgrades (version) VALUES (1);

CREATE TABLE IF NOT EXISTS restricted_bases (
  base_id TEXT PRIMARY KEY REFERENCES bases(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS base_readers (
  base_id TEXT NOT NULL REFERENCES restricted_bases(base_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (base_id, user_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS readers_membership ON base_readers(workspace_id, user_id);

-- A deleted resource must never turn a narrow scope into an unrestricted one.
CREATE TABLE IF NOT EXISTS token_policies (
  token_id TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
  workspace_id TEXT,
  base_id TEXT,
  level TEXT NOT NULL CHECK (level IN ('read','write','schema')),
  expires_at INTEGER NOT NULL,
  CHECK (base_id IS NULL OR workspace_id IS NOT NULL)
);
-- Existing tokens get a 90 day rotation window, without changing their record or schema rights.
INSERT OR IGNORE INTO token_policies (token_id, level, expires_at)
  SELECT id, 'schema', unixepoch() * 1000 + 7776000000 FROM api_tokens;
