BEGIN;
ALTER TABLE organization_members ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT 'customer_support' CHECK(department IN ('customer_support','sales','human_resources','operations','product'));
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS support_department text NOT NULL DEFAULT 'customer_support' CHECK(support_department IN ('customer_support','sales','human_resources','operations','product'));
ALTER TABLE human_handoff_requests ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT 'customer_support' CHECK(department IN ('customer_support','sales','human_resources','operations','product'));
COMMIT;
