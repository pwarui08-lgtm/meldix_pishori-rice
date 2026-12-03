-- Stock is now counted in kilograms. Safe to run many times; the server runs this at startup.
-- Existing products start at 0 kg (shown as "Out of stock") until you enter their real stock in Admin.
-- The database itself refuses a negative stock count, so stock can never go below zero.
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_kg NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (stock_kg >= 0);
COMMENT ON COLUMN products.in_stock IS 'No longer used. Stock is counted in stock_kg.';

-- Remembers which orders are currently holding stock, so cancelling an order returns its kilograms
-- exactly once (and orders placed before stock counting existed never change the count).
CREATE TABLE IF NOT EXISTS stock_holds (
  order_id   TEXT PRIMARY KEY,
  active     BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Keep this private: with RLS on and no policies, Supabase's public API cannot read or change it.
ALTER TABLE stock_holds ENABLE ROW LEVEL SECURITY;
