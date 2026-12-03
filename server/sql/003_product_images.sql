-- Product pictures uploaded from the Admin page. Safe to run many times; the server runs this at startup.
-- The id is the SHA-256 of the picture bytes, so uploading the same picture twice stores it once.
CREATE TABLE IF NOT EXISTS product_images (
  id           TEXT PRIMARY KEY,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  data         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Keep this private: with RLS on and no policies, Supabase's public API cannot read or change it.
-- The Express server connects directly to Postgres and is not affected.
ALTER TABLE product_images ENABLE ROW LEVEL SECURITY;
