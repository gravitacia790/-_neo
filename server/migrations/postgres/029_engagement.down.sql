-- Keep edited publications on rollback. Only remove unchanged built-in examples.
DELETE FROM seminar_materials WHERE category='expert' AND created_by IS NULL AND created_at=updated_at AND archived_at IS NULL;
DROP TABLE cancelled_bookings;
DROP TABLE publication_hits;
DROP TABLE publication_audience;
ALTER TABLE announcements DROP COLUMN publication_key;
ALTER TABLE seminar_materials DROP COLUMN archived_at;
