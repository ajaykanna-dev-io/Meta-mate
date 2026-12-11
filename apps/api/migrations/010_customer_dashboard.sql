BEGIN;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS customer_satisfied boolean,
  ADD COLUMN IF NOT EXISTS customer_feedback text CHECK (length(customer_feedback) <= 2000);

CREATE INDEX IF NOT EXISTS conversations_customer_created_idx
  ON conversations(customer_id, created_at DESC);

COMMIT;
