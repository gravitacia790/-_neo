ALTER TABLE registration_links ADD COLUMN max_registrations INTEGER CHECK (max_registrations > 0);
ALTER TABLE registration_applications ADD COLUMN password_hash TEXT;
ALTER TABLE registration_applications ADD COLUMN uses_chosen_password BOOLEAN NOT NULL DEFAULT FALSE;
