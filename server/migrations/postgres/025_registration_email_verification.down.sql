DROP TABLE registration_verifications;
ALTER TABLE registration_applications DROP COLUMN email_verified_at;
ALTER TABLE registration_links DROP COLUMN verify_email;
