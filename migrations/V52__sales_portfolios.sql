-- V52: account managers, sales team leads and field reps only see their own portfolio (enforced by row-level security).
-- * app.portfolio (set per transaction by the backend from the job role):
--     ''     no limit (HQ admins, platform admins, background jobs, client portal: limited by its own policies);
--     'own'  account manager: own clients, shared clients and unassigned clients, and everything linked to them;
--     'team' sales team lead: the same for the lead and every account manager whose team lead they are;
--     'rep'  field representative: own visits and the stores of those visits.
-- * A client can have several account managers: clients.account_manager_id (primary) plus client_account_managers (shared).
-- * Only customers (entity_category client / vendor_client) are allocated; suppliers and other third parties stay visible.
-- * Company-level finance (invoices, purchase invoices and orders, financial plans without a visible client) is hidden.

BEGIN;

ALTER TABLE users ADD COLUMN team_lead_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX idx_users_team_lead ON users (tenant_id, team_lead_id) WHERE team_lead_id IS NOT NULL;

CREATE TABLE client_account_managers (
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (client_id, user_id)
);
CREATE INDEX idx_client_account_managers_user ON client_account_managers (tenant_id, user_id);
ALTER TABLE client_account_managers ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_client_account_managers_policy ON client_account_managers FOR ALL
    USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- Financial plans name their client in metadata; a real column lets row-level security use it.
ALTER TABLE financial_models ADD COLUMN client_id UUID;
CREATE OR REPLACE FUNCTION financial_models_client_from_metadata() RETURNS TRIGGER
    LANGUAGE plpgsql AS $$
BEGIN
    NEW.client_id := CASE WHEN NEW.metadata->>'clientId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                          THEN (NEW.metadata->>'clientId')::uuid END;
    RETURN NEW;
END $$;
CREATE TRIGGER trg_financial_models_client BEFORE INSERT OR UPDATE OF metadata ON financial_models
    FOR EACH ROW EXECUTE FUNCTION financial_models_client_from_metadata();
-- Backfill without the IDMS lock and updated_at triggers: locked (final) plans keep their content, only the new column is filled.
ALTER TABLE financial_models DISABLE TRIGGER USER;
UPDATE financial_models SET client_id = (metadata->>'clientId')::uuid
 WHERE metadata->>'clientId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
ALTER TABLE financial_models ENABLE TRIGGER USER;
CREATE INDEX idx_financial_models_client ON financial_models (tenant_id, client_id);

CREATE OR REPLACE FUNCTION app_portfolio() RETURNS TEXT
    LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('app.portfolio', true), ''), 'all') $$;

-- The portfolio lists below are computed once per transaction and cached in transaction-local settings, because
-- policies of child tables evaluate them once per parent row.
CREATE OR REPLACE FUNCTION app_portfolio_cache(key TEXT, compute TEXT) RETURNS UUID[]
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    cached TEXT := current_setting('app.portfolio_' || key, true);
    result UUID[];
BEGIN
    IF cached IS NOT NULL AND cached <> '' THEN
        RETURN cached::uuid[];
    END IF;
    EXECUTE compute INTO result;
    PERFORM set_config('app.portfolio_' || key, COALESCE(result, '{}')::text, true);
    RETURN COALESCE(result, '{}');
END $$;

-- Users whose clients make up the portfolio: the signed-in user, plus their team for a team lead.
CREATE OR REPLACE FUNCTION app_portfolio_users() RETURNS UUID[]
    LANGUAGE sql STABLE AS $$
    SELECT CASE app_portfolio()
        WHEN 'own' THEN ARRAY[app_current_user()]
        WHEN 'team' THEN app_portfolio_cache('users',
            'SELECT ARRAY(SELECT app_current_user() UNION
                          SELECT u.id FROM users u WHERE u.tenant_id = app_current_tenant() AND u.team_lead_id = app_current_user())')
        ELSE ARRAY[]::uuid[] END
$$;

-- Customers outside the portfolio: assigned to account managers, none of whom is in the portfolio.
CREATE OR REPLACE FUNCTION app_portfolio_hidden_clients() RETURNS UUID[]
    LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN app_portfolio() IN ('own', 'team') THEN app_portfolio_cache('hidden', $q$
        WITH p AS (SELECT app_portfolio_users() AS ids)
        SELECT ARRAY(
            SELECT c.id FROM clients c, p
             WHERE c.tenant_id = app_current_tenant()
               AND c.entity_category IN ('client', 'vendor_client')
               AND (c.account_manager_id IS NOT NULL OR EXISTS (SELECT 1 FROM client_account_managers m WHERE m.client_id = c.id))
               AND (c.account_manager_id IS NULL OR c.account_manager_id <> ALL (p.ids))
               AND NOT EXISTS (SELECT 1 FROM client_account_managers m WHERE m.client_id = c.id AND m.user_id = ANY (p.ids)))
    $q$) ELSE ARRAY[]::uuid[] END
$$;

-- Customers inside the portfolio (own, shared, team and unassigned).
CREATE OR REPLACE FUNCTION app_portfolio_clients() RETURNS UUID[]
    LANGUAGE sql STABLE AS $$
    SELECT app_portfolio_cache('clients', $q$
        SELECT ARRAY(SELECT c.id FROM clients c
                      WHERE c.tenant_id = app_current_tenant() AND c.entity_category IN ('client', 'vendor_client')
                        AND c.id <> ALL (app_portfolio_hidden_clients()))
    $q$)
$$;

-- Stores of the portfolio: of a portfolio customer (sales), or visited by the field rep.
CREATE OR REPLACE FUNCTION app_portfolio_stores() RETURNS UUID[]
    LANGUAGE sql STABLE AS $$
    SELECT CASE app_portfolio()
        WHEN 'rep' THEN app_portfolio_cache('stores', $q$
            SELECT ARRAY(SELECT DISTINCT v.store_id FROM merchandising_visits v
                          WHERE v.tenant_id = app_current_tenant() AND v.field_rep_id = app_current_user())
        $q$)
        WHEN 'all' THEN ARRAY[]::uuid[]
        ELSE app_portfolio_cache('stores', $q$
            SELECT ARRAY(SELECT s.id FROM stores s
                          WHERE s.tenant_id = app_current_tenant() AND s.client_id = ANY (app_portfolio_clients()))
        $q$) END
$$;

DO $$
DECLARE
    t TEXT;
    sales CONSTANT TEXT := 'app_portfolio() NOT IN (''own'', ''team'')';
    linked CONSTANT TEXT := 'client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))';
    owned CONSTANT TEXT := 'client_id = ANY ((SELECT app_portfolio_clients())::uuid[])';
    rule TEXT;
BEGIN
    -- Records that belong to a client; records without a client stay visible.
    FOREACH t IN ARRAY ARRAY['contacts', 'price_lists', 'room_documents', 'credit_holds', 'agreements', 'digital_sales_rooms',
                             'rma_cases', 'stock_protection_claims', 'survey_dispatches', 'survey_responses', 'survey_dispatch_clients'] LOOP
        rule := format('%s OR %s', sales, linked);
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (%s) WITH CHECK (%s)', t || '_portfolio_policy', t, rule, rule);
    END LOOP;
    -- Company finance: only records of a customer in the portfolio.
    FOREACH t IN ARRAY ARRAY['invoices', 'purchase_invoices', 'purchase_orders', 'financial_models'] LOOP
        rule := format('%s OR %s', sales, owned);
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (%s) WITH CHECK (%s)', t || '_portfolio_policy', t, rule, rule);
    END LOOP;
END $$;

CREATE POLICY clients_portfolio_policy ON clients AS RESTRICTIVE FOR ALL
    USING (app_portfolio() NOT IN ('own', 'team') OR NOT (id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])))
    WITH CHECK (true);

CREATE POLICY deals_portfolio_policy ON deals AS RESTRICTIVE FOR ALL
    USING (app_portfolio() NOT IN ('own', 'team') OR owner_id = ANY ((SELECT app_portfolio_users())::uuid[])
           OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])))
    WITH CHECK (app_portfolio() NOT IN ('own', 'team') OR owner_id = ANY ((SELECT app_portfolio_users())::uuid[])
           OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])));

CREATE POLICY calendar_events_portfolio_policy ON calendar_events AS RESTRICTIVE FOR ALL
    USING (app_portfolio() NOT IN ('own', 'team') OR client_id IS NULL OR created_by = app_current_user()
           OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR EXISTS (SELECT 1 FROM calendar_event_attendees a WHERE a.event_id = calendar_events.id AND a.user_id = app_current_user()))
    WITH CHECK (true);

CREATE POLICY stores_portfolio_policy ON stores AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR id = ANY ((SELECT app_portfolio_stores())::uuid[]))
    WITH CHECK (true);

CREATE POLICY merchandising_visits_portfolio_policy ON merchandising_visits AS RESTRICTIVE FOR ALL
    USING (CASE app_portfolio()
               WHEN 'all' THEN true
               WHEN 'rep' THEN field_rep_id = app_current_user()
               ELSE store_id = ANY ((SELECT app_portfolio_stores())::uuid[]) END)
    WITH CHECK (true);

CREATE POLICY exceptions_portfolio_policy ON exceptions AS RESTRICTIVE FOR ALL
    USING (CASE app_portfolio()
               WHEN 'all' THEN true
               WHEN 'rep' THEN owner_id = app_current_user() OR store_id = ANY ((SELECT app_portfolio_stores())::uuid[])
               ELSE owner_id = ANY ((SELECT app_portfolio_users())::uuid[])
                    OR (client_id IS NOT NULL AND NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])))
                    OR (client_id IS NULL AND store_id = ANY ((SELECT app_portfolio_stores())::uuid[])) END)
    WITH CHECK (true);

CREATE POLICY field_orders_portfolio_policy ON field_orders AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR store_id = ANY ((SELECT app_portfolio_stores())::uuid[])) WITH CHECK (true);
CREATE POLICY rackjob_checks_portfolio_policy ON rackjob_checks AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR store_id = ANY ((SELECT app_portfolio_stores())::uuid[])) WITH CHECK (true);

CREATE POLICY work_orders_portfolio_policy ON work_orders AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR assigned_user_id = app_current_user()
           OR EXISTS (SELECT 1 FROM merchandising_visits v WHERE v.work_order_id = work_orders.id))
    WITH CHECK (true);

CREATE POLICY shift_logs_portfolio_policy ON shift_logs AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR user_id = app_current_user())
    WITH CHECK (true);

CREATE POLICY approval_requests_portfolio_policy ON approval_requests AS RESTRICTIVE FOR ALL
    USING (app_portfolio() = 'all' OR requested_by = app_current_user() OR requested_by = ANY ((SELECT app_portfolio_users())::uuid[])
           OR EXISTS (SELECT 1 FROM approval_steps s WHERE s.request_id = approval_requests.id AND s.approver_id = app_current_user()))
    WITH CHECK (true);

-- Child records follow their parent (the parent's own policies decide).
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT * FROM (VALUES
        ('invoice_lines', 'invoices', 'invoice_id'),
        ('invoice_payments', 'invoices', 'invoice_id'),
        ('financial_line_items', 'financial_models', 'model_id'),
        ('deal_notes', 'deals', 'deal_id'),
        ('deal_onboarding_items', 'deals', 'deal_id'),
        ('deal_stage_changes', 'deals', 'deal_id'),
        ('dsr_activities', 'digital_sales_rooms', 'dsr_id'),
        ('agreement_signatures', 'agreements', 'agreement_id'),
        ('purchase_order_lines', 'purchase_orders', 'purchase_order_id'),
        ('visit_reports', 'merchandising_visits', 'visit_id'),
        ('visit_media', 'merchandising_visits', 'visit_id'),
        ('work_order_logs', 'work_orders', 'work_order_id')
    ) AS x(child, parent, fk) LOOP
        EXECUTE format(
            'CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (app_portfolio() = ''all'' OR EXISTS (SELECT 1 FROM %I p WHERE p.id = %I.%I)) WITH CHECK (true)',
            r.child || '_portfolio_policy', r.child, r.parent, r.child, r.fk);
    END LOOP;
END $$;

COMMIT;
