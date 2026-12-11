BEGIN;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolution_status text NOT NULL DEFAULT 'open' CHECK(resolution_status IN ('open','resolved'));
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolution_note text CHECK(length(resolution_note)<=2000);
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
CREATE INDEX IF NOT EXISTS conversations_support_resolved_idx ON conversations(organization_id,resolved_by) WHERE resolution_status='resolved';
COMMIT;
