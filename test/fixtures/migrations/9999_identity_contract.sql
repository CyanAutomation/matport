-- Test-only model of MatMetrics' legacy identity mapping invariant.
-- This migration is outside Wrangler's production migrations_dir.
CREATE TABLE app_users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE auth_identities (
  id TEXT PRIMARY KEY,
  app_user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider = 'better-auth'),
  provider_subject TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (provider, provider_subject),
  UNIQUE (app_user_id, provider)
) STRICT;

CREATE INDEX auth_identities_user_idx ON auth_identities (app_user_id);

CREATE TRIGGER reject_better_auth_identity_conflict_before_user_insert
BEFORE INSERT ON user
WHEN EXISTS (
  SELECT 1
  FROM auth_identities
  WHERE provider = 'better-auth'
    AND (
      (provider_subject = NEW.id AND app_user_id <> NEW.id)
      OR (app_user_id = NEW.id AND provider_subject <> NEW.id)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'BETTER_AUTH_IDENTITY_CONFLICT');
END;

CREATE TRIGGER ensure_better_auth_identity_after_user_insert
AFTER INSERT ON user
BEGIN
  INSERT OR IGNORE INTO app_users (id, created_at, updated_at)
  VALUES (
    NEW.id,
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
  );
  INSERT INTO auth_identities (
    id, app_user_id, provider, provider_subject, created_at
  ) VALUES (
    'better-auth:' || NEW.id,
    NEW.id,
    'better-auth',
    NEW.id,
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
  ) ON CONFLICT(provider, provider_subject) DO NOTHING;
END;
