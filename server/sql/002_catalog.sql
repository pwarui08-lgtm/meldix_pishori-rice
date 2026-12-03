-- Products and site settings (delivery fees). Safe to run many times; the server runs this at startup.
CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price       NUMERIC(10,2) NOT NULL CHECK (price > 0),
  image       TEXT NOT NULL DEFAULT '/images/grade1.svg',
  badge       TEXT NOT NULL DEFAULT '',
  in_stock    BOOLEAN NOT NULL DEFAULT true,
  active      BOOLEAN NOT NULL DEFAULT true,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Starting catalog: added only once, so products you delete later never come back.
INSERT INTO products (id, name, description, price, image, badge, in_stock, active, sort_order)
SELECT v.* FROM (VALUES
  ('grade-1', 'Grade 1 Pishori Rice', 'Premium long-grain aromatic rice, carefully cleaned and polished.', 180, '/images/grade1.svg', 'Premium', true, true, 1),
  ('grade-2', 'Grade 2 Pishori Rice', 'Excellent quality Pishori rice with natural aroma and great taste.', 150, '/images/grade2.svg', 'Popular', true, true, 2),
  ('grade-3', 'Grade 3 Pishori Rice', 'Affordable everyday rice, wholesome and ideal for family meals.', 120, '/images/grade3.svg', 'Value', true, true, 3),
  ('dog-rice', 'Dog Rice', 'Nutritious rice for animal feeding at a budget-friendly price.', 130, '/images/dog-rice.svg', 'Economy', true, true, 4)
) AS v(id, name, description, price, image, badge, in_stock, active, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM site_settings WHERE key = 'catalog_seeded');

INSERT INTO site_settings (key, value) VALUES ('catalog_seeded', 'true'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO site_settings (key, value) VALUES ('delivery_fees', '{"mwea": 150, "nearby": 300, "county": 500}'::jsonb) ON CONFLICT (key) DO NOTHING;

-- Keep these private: with RLS on and no policies, Supabase's public API cannot read or change them.
-- The Express server connects directly to Postgres and is not affected.
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_settings ENABLE ROW LEVEL SECURITY;
