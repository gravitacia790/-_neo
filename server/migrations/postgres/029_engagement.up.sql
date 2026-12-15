-- 026-028 are reserved for the separate release candidate.
ALTER TABLE seminar_materials ADD COLUMN archived_at TIMESTAMPTZ;
ALTER TABLE announcements ADD COLUMN publication_key TEXT;
CREATE TABLE publication_audience (
  announcement_id BIGINT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (announcement_id, user_id)
);
CREATE TABLE publication_hits (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  publication_key TEXT NOT NULL,
  section TEXT NOT NULL,
  action TEXT NOT NULL,
  announcement_id BIGINT REFERENCES announcements(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX publication_time ON publication_hits(created_at, publication_key);
CREATE INDEX publication_user ON publication_hits(user_id);
CREATE TABLE cancelled_bookings (
  registration_id BIGINT PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registered_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  registered_at TIMESTAMPTZ NOT NULL,
  cancelled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO seminar_materials (title,description,url,category,material_type) VALUES
('Финансовая автономия школы','Привлечение внебюджетных средств, гранты, партнёрства с бизнесом. Реальные кейсы.','','expert','link'),
('Управление изменениями','Как внедрить новые практики без сопротивления коллектива? Опыт директоров из Московской области.','','expert','link'),
('Тренды в образовании 2026','Цифровая трансформация, персонализация обучения, развитие soft skills. Эксперты сообщества делятся прогнозами.','','expert','link');
