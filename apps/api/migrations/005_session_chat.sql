BEGIN;
CREATE TABLE IF NOT EXISTS session_chat_turns (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  session_id uuid NOT NULL,
  question text NOT NULL CHECK(length(question) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','failed')),
  answer jsonb,
  error text,
  locked_until timestamptz NOT NULL DEFAULT now()+interval '4 minutes',
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY(user_id,session_id) REFERENCES demo_sessions(user_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS session_chat_turns_pending_idx ON session_chat_turns(session_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS session_chat_turns_history_idx ON session_chat_turns(user_id,session_id,created_at DESC,id DESC);
ALTER TABLE session_chat_turns ENABLE ROW LEVEL SECURITY;
COMMIT;
