ALTER TABLE registration_links ADD COLUMN verify_email BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE registration_applications ADD COLUMN email_verified_at TIMESTAMPTZ;

CREATE TABLE registration_verifications (
  id TEXT PRIMARY KEY,
  link_id BIGINT NOT NULL REFERENCES registration_links(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_registration_verifications_expires_at ON registration_verifications(expires_at);
