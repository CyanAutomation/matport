CREATE TABLE pilot_mailbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('verification', 'password-reset')),
  recipient TEXT NOT NULL CHECK (recipient = 'synthetic-pilot@example.test'),
  url TEXT NOT NULL CHECK (length(url) <= 4096),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX pilot_mailbox_expiry_idx ON pilot_mailbox (expires_at);
