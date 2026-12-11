BEGIN;
CREATE TABLE IF NOT EXISTS browser_demo_runs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  session_id uuid NOT NULL,
  url text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','partial','failed','cancelled')),
  report jsonb NOT NULL DEFAULT '{"workflows":[],"observations":[]}'::jsonb,
  error text,
  lease_id uuid,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(user_id, session_id) REFERENCES demo_sessions(user_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS browser_demo_runs_active_session_idx ON browser_demo_runs(session_id) WHERE status IN ('queued','running');
CREATE INDEX IF NOT EXISTS browser_demo_runs_history_idx ON browser_demo_runs(user_id, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS browser_demo_runs_queue_idx ON browser_demo_runs(status, created_at);
ALTER TABLE browser_demo_runs ENABLE ROW LEVEL SECURITY;
COMMIT;
