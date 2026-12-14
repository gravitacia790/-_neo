-- Only documented grants for a specific purpose. No backfill from profiles.consent.
CREATE TABLE ai_permissions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('advice', 'search', 'index', 'plan')),
  policy_version TEXT NOT NULL CHECK (policy_version <> ''),
  evidence_ref TEXT NOT NULL CHECK (evidence_ref <> ''),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE UNIQUE INDEX ai_permissions_current ON ai_permissions(user_id,purpose,policy_version) WHERE revoked_at IS NULL;
