-- Passkeys (WebAuthn discoverable credentials) for password and email-code accounts.
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  backed_up INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_passkeys_user ON passkeys(user_id);

-- Single-use ceremony challenges; only their hashes are stored.
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'register', 'confirm')),
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_webauthn_challenges_expiry ON webauthn_challenges(expires_at);

-- A passkey confirmation counts as fresh proof for this session for five minutes.
CREATE TABLE IF NOT EXISTS passkey_confirmations (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  verified_at INTEGER NOT NULL
);

-- How a session was created: password, code, passkey or oidc. Older sessions stay NULL.
ALTER TABLE sessions ADD COLUMN method TEXT;
-- When the person last chose "Not now" on the passkey prompt.
ALTER TABLE users ADD COLUMN passkey_nudge_at INTEGER;
