BEGIN;
ALTER TABLE browser_demo_runs DROP CONSTRAINT IF EXISTS browser_demo_runs_status_check;
ALTER TABLE browser_demo_runs ADD CONSTRAINT browser_demo_runs_status_check
  CHECK(status IN ('queued','running','waiting_input','succeeded','partial','failed','cancelled'));
DROP INDEX IF EXISTS browser_demo_runs_active_session_idx;
CREATE UNIQUE INDEX browser_demo_runs_active_session_idx ON browser_demo_runs(session_id) WHERE status IN ('queued','running','waiting_input');
CREATE TABLE IF NOT EXISTS browser_demo_questions (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES browser_demo_runs(id) ON DELETE CASCADE,
  question jsonb NOT NULL,
  answer jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','applied','rejected','expired')),
  result jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz
);
CREATE INDEX IF NOT EXISTS browser_demo_questions_run_idx ON browser_demo_questions(run_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS browser_demo_questions_pending_idx ON browser_demo_questions(run_id) WHERE status='pending';
ALTER TABLE browser_demo_questions ENABLE ROW LEVEL SECURITY;
COMMIT;
