CREATE TABLE IF NOT EXISTS instance_storage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision TEXT NOT NULL,
  secret_enc TEXT
);
