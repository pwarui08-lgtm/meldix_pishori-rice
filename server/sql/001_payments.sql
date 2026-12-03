-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Adds a table that records every Pesapal payment attempt. Does not change the orders table.
CREATE TABLE IF NOT EXISTS payments (
  id                 BIGSERIAL PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  merchant_reference TEXT NOT NULL UNIQUE,
  tracking_id        TEXT UNIQUE,
  amount             NUMERIC NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'KES',
  status             TEXT NOT NULL DEFAULT 'pending',
  payment_method     TEXT,
  confirmation_code  TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);

-- Keep payment records private: with RLS on and no policies, Supabase's public API cannot read them.
-- The Express server connects directly to Postgres and is not affected.
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
