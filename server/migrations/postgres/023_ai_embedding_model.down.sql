DELETE FROM director_ai_profiles WHERE embedding_model <> 'text-embedding-3-small';
ALTER TABLE director_ai_profiles DROP COLUMN IF EXISTS embedding_model;
