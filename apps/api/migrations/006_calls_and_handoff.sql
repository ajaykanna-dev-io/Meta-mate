BEGIN;
CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organization_members (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('owner','support')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(organization_id,user_id)
);
CREATE INDEX IF NOT EXISTS organization_members_user_idx ON organization_members(user_id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS products_organization_id_idx ON products(organization_id,id);
CREATE TABLE IF NOT EXISTS ai_agents (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK(length(description)<=2000),
  published boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id,id),
  FOREIGN KEY(organization_id,product_id) REFERENCES products(organization_id,id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS ai_agents_catalog_idx ON ai_agents(published,created_at DESC);
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  ai_agent_id uuid NOT NULL,
  demo_session_id uuid NOT NULL UNIQUE,
  client_request_id uuid NOT NULL,
  status text NOT NULL CHECK(status IN ('initializing','ai_connecting','ai_active','handoff_requested','waiting_for_human','human_connecting','human_active','ai_resuming','completed','failed')),
  current_handler_type text NOT NULL CHECK(current_handler_type IN ('ai','human','paused','none')),
  current_handler_id uuid REFERENCES users(id) ON DELETE SET NULL,
  control_epoch integer NOT NULL DEFAULT 0,
  ai_turn_id uuid,
  browser_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE(customer_id,client_request_id),
  UNIQUE(organization_id,id),
  FOREIGN KEY(organization_id,product_id) REFERENCES products(organization_id,id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(organization_id,ai_agent_id) REFERENCES ai_agents(organization_id,id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(customer_id,demo_session_id) REFERENCES demo_sessions(user_id,id) ON DELETE CASCADE,
  CHECK(current_handler_type!='human' OR current_handler_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS conversations_customer_active_idx ON conversations(customer_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS conversations_org_status_idx ON conversations(organization_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS conversation_participants (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  participant_type text NOT NULL CHECK(participant_type IN ('customer','human')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  UNIQUE(conversation_id,user_id)
);
CREATE TABLE IF NOT EXISTS call_sessions (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  status text NOT NULL,
  voice_provider text NOT NULL DEFAULT 'gemini',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  duration_seconds integer,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS conversation_messages (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_type text NOT NULL CHECK(sender_type IN ('customer','ai','human','system')),
  client_message_id uuid,
  message_type text NOT NULL DEFAULT 'text' CHECK(message_type IN ('text','voice','event')),
  audience text NOT NULL DEFAULT 'all' CHECK(audience IN ('all','support')),
  content text NOT NULL CHECK(length(content)<=8000),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(conversation_id,sender_id,client_message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS conversation_ai_reply_idx ON conversation_messages(conversation_id,(metadata->>'replyTo')) WHERE sender_type='ai' AND metadata ? 'replyTo';
CREATE INDEX IF NOT EXISTS conversation_messages_history_idx ON conversation_messages(conversation_id,sequence);
CREATE TABLE IF NOT EXISTS human_handoff_requests (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  reason_code text NOT NULL,
  reason text NOT NULL CHECK(length(reason)<=2000),
  summary text NOT NULL CHECK(length(summary)<=16000),
  status text NOT NULL CHECK(status IN ('waiting','assigned','accepted','resolved','cancelled')),
  contact_request jsonb,
  requested_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  resolved_at timestamptz,
  FOREIGN KEY(organization_id,conversation_id) REFERENCES conversations(organization_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS human_handoff_active_idx ON human_handoff_requests(conversation_id) WHERE status IN ('waiting','assigned','accepted');
CREATE INDEX IF NOT EXISTS human_handoff_queue_idx ON human_handoff_requests(organization_id,status,requested_at);
CREATE TABLE IF NOT EXISTS human_agent_presence (
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  availability_status text NOT NULL CHECK(availability_status IN ('available','away','offline','busy')),
  active_conversation_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(organization_id,user_id),
  FOREIGN KEY(organization_id,user_id) REFERENCES organization_members(organization_id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(organization_id,active_conversation_id) REFERENCES conversations(organization_id,id) ON DELETE SET NULL (active_conversation_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS human_agent_single_call_idx ON human_agent_presence(user_id) WHERE active_conversation_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS conversation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversation_events_history_idx ON conversation_events(conversation_id,id);
CREATE TABLE IF NOT EXISTS teammate_notifications (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  handoff_id uuid NOT NULL REFERENCES human_handoff_requests(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,handoff_id)
);
CREATE TABLE IF NOT EXISTS call_voice_inputs (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_message_id uuid NOT NULL,
  audio_hash text NOT NULL,
  status text NOT NULL CHECK(status IN ('processing','complete','failed')),
  transcript text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(conversation_id,user_id,client_message_id)
);
ALTER TABLE browser_demo_runs ADD COLUMN IF NOT EXISTS control_state text NOT NULL DEFAULT 'running' CHECK(control_state IN ('running','paused'));
ALTER TABLE browser_demo_runs ADD COLUMN IF NOT EXISTS control_ack text;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE human_handoff_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE human_agent_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE teammate_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_voice_inputs ENABLE ROW LEVEL SECURITY;
COMMIT;
