-- An operator policy is not a collection of individual consents.
CREATE TABLE ai_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  binding TEXT NOT NULL DEFAULT '',
  features TEXT NOT NULL DEFAULT ''
);
INSERT INTO ai_control (id) VALUES (1);
CREATE TABLE ai_control_log (
  revision INTEGER PRIMARY KEY,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  policy_version TEXT NOT NULL,
  basis_ref TEXT NOT NULL,
  features TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE ai_exclusions (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  excluded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, purpose)
);
INSERT INTO ai_exclusions (user_id, purpose)
SELECT DISTINCT user_id, purpose FROM ai_permissions WHERE revoked_at IS NOT NULL;
ALTER TABLE director_ai_profiles ADD COLUMN central_binding TEXT;
