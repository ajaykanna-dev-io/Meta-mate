BEGIN;

ALTER TABLE products ADD COLUMN IF NOT EXISTS login_config jsonb;

CREATE TABLE IF NOT EXISTS demo_bookings (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  ai_agent_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  conversation_id uuid UNIQUE REFERENCES conversations(id) ON DELETE SET NULL,
  mode text NOT NULL CHECK (mode IN ('solo', 'assisted')),
  requested_department text NOT NULL DEFAULT 'customer_support' CHECK (requested_department IN ('customer_support', 'sales', 'human_resources', 'operations', 'product')),
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  goal text NOT NULL DEFAULT '' CHECK (length(goal) <= 2000),
  company text NOT NULL DEFAULT '' CHECK (length(company) <= 200),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'active', 'completed', 'cancelled')),
  calendar_event jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (organization_id, ai_agent_id) REFERENCES ai_agents(organization_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS demo_bookings_org_idx ON demo_bookings(organization_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS demo_bookings_customer_idx ON demo_bookings(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS demo_bookings_owner_idx ON demo_bookings(assigned_owner_id, status, scheduled_for);

CREATE TABLE IF NOT EXISTS demo_analytics (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  duration_seconds integer,
  questions_asked jsonb NOT NULL DEFAULT '[]'::jsonb,
  confusion_points jsonb NOT NULL DEFAULT '[]'::jsonb,
  handoff_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  product_insights jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text NOT NULL DEFAULT '',
  outcome text NOT NULL DEFAULT 'completed',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS demo_analytics_org_idx ON demo_analytics(organization_id, created_at DESC);

ALTER TABLE demo_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_analytics ENABLE ROW LEVEL SECURITY;

COMMIT;
