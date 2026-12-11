BEGIN;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS browser_session_id uuid,
  ADD COLUMN IF NOT EXISTS browser_state jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE conversations
SET browser_session_id = id
WHERE browser_session_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS conversations_browser_session_idx
  ON conversations(browser_session_id)
  WHERE browser_session_id IS NOT NULL;

COMMIT;
