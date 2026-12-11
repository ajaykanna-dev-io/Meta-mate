BEGIN;
CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'discovering', 'ready', 'failed')),
  knowledge jsonb,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  lease_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, url)
);
CREATE INDEX IF NOT EXISTS products_user_created_idx ON products(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS products_work_idx ON products(status, locked_until, created_at);
-- Only the Node API accesses these tables. No Supabase browser/anonymous access.
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_events ENABLE ROW LEVEL SECURITY;
COMMIT;
