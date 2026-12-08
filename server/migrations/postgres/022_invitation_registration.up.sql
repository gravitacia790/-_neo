CREATE TABLE IF NOT EXISTS registration_links (
  id BIGSERIAL PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS registration_applications (
  id BIGSERIAL PRIMARY KEY,
  link_id BIGINT REFERENCES registration_links(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  delivery_status TEXT NOT NULL DEFAULT 'not_sent' CHECK (delivery_status IN ('not_sent', 'sending', 'sent', 'failed')),
  delivery_started_at TIMESTAMPTZ,
  credentials_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_registration_applications_status_created
  ON registration_applications(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_registration_applications_link ON registration_applications(link_id);

-- Keep previously submitted applications and their existing accounts available to administrators.
INSERT INTO registration_applications (name, email, status, user_id, created_at)
SELECT name, email, approval_status, id, created_at
FROM users
WHERE role = 'director' AND approval_status IN ('pending', 'rejected')
ON CONFLICT (email) DO NOTHING;
