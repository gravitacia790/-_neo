-- Permanent keys outlive the last 20 activities shown in the profile.
CREATE TABLE rating_awards (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  award_key TEXT NOT NULL,
  points INTEGER NOT NULL,
  PRIMARY KEY (user_id, award_key)
);

-- Never add or subtract historical points. A zero marker protects existing profiles.
INSERT INTO rating_awards (user_id, award_key, points)
SELECT DISTINCT user_id, 'profile', 0 FROM rating_activities WHERE type = 'profile_update';
INSERT INTO rating_awards (user_id, award_key, points)
SELECT user_id, 'profile', 0 FROM profiles
WHERE (COALESCE(experience, '') <> '' OR COALESCE(city, '') <> '' OR COALESCE(interests, '') <> '')
ON CONFLICT (user_id, award_key) DO NOTHING;

ALTER TABLE events ADD COLUMN speaker_requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE events ADD COLUMN speaker_confirmed_at TIMESTAMPTZ;
