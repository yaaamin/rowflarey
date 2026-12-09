-- The Worker seeds the singleton once, with the legacy policy for existing installs.
CREATE TABLE IF NOT EXISTS instance_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  setup_completed_at INTEGER,
  signup_policy TEXT NOT NULL CHECK (signup_policy IN ('invite_only', 'open'))
);

CREATE TABLE IF NOT EXISTS instance_admins (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  granted_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS instance_policy_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  old_policy TEXT NOT NULL,
  new_policy TEXT NOT NULL
);

-- An operator can grant access again with a new adoption secret, never by replaying one.
CREATE TABLE IF NOT EXISTS instance_admin_adoptions (
  code_hash TEXT PRIMARY KEY,
  target_user_id TEXT NOT NULL,
  adopted_at INTEGER NOT NULL
);
