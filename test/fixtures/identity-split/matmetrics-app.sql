-- Post-split MatMetrics-owned tables. The mapping table mirrors the app_users
-- and auth_identities definitions in MatMetrics migration 0003; it has no
-- Better Auth user table or cross-database foreign key.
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

CREATE TRIGGER reject_conflicting_better_auth_mapping
BEFORE INSERT ON auth_identities
WHEN EXISTS (
  SELECT 1
  FROM auth_identities AS existing
  WHERE existing.provider = 'better-auth'
    AND (
      (existing.provider_subject = NEW.provider_subject AND existing.app_user_id <> NEW.app_user_id)
      OR (existing.app_user_id = NEW.app_user_id AND existing.provider_subject <> NEW.provider_subject)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'IDENTITY_MAPPING_CONFLICT');
END;

CREATE TABLE user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  preferences_json TEXT NOT NULL CHECK (json_valid(preferences_json)),
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE plugin_enabled_overrides (
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  plugin_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, plugin_id)
) STRICT;
