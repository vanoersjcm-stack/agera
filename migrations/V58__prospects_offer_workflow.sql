-- Agera Suite - V58: Prospect vs Client lifecycle and the offer workflow (directive 3.5).
-- One organisation record; lifecycle says whether it is still a prospect or already a (contracted) client.
-- Prospects may have deals, proposals and a pre-sale client room, but no invoices, financial plans or stores
-- (and therefore no store visits or work orders). Deals gain Proposal, Won and Lost stages, a next follow-up
-- date and versioned proposals; stage win chances are a workspace setting for the weighted pipeline.

BEGIN;

ALTER TABLE clients
    ADD COLUMN lifecycle        VARCHAR(10)    NOT NULL DEFAULT 'client',
    ADD COLUMN became_client_at TIMESTAMPTZ(3),
    ADD CONSTRAINT chk_clients_lifecycle CHECK (lifecycle IN ('prospect', 'client'));

-- Existing relations without any agreement, invoice, financial plan or store were never contracted: prospects.
UPDATE clients c SET lifecycle = 'prospect'
 WHERE c.entity_category IN ('client', 'vendor_client')
   AND NOT EXISTS (SELECT 1 FROM agreements a WHERE a.tenant_id = c.tenant_id AND a.client_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.tenant_id = c.tenant_id AND i.client_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM financial_models m WHERE m.tenant_id = c.tenant_id AND m.client_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM stores s WHERE s.tenant_id = c.tenant_id AND s.client_id = c.id);
CREATE INDEX idx_clients_lifecycle ON clients (tenant_id, lifecycle);

-- Hard gate: client-only records refuse a prospect (SQLSTATE AG400 is answered as 400 by the API).
CREATE OR REPLACE FUNCTION app_refuse_prospect() RETURNS TRIGGER
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS NOT NULL AND EXISTS (SELECT 1 FROM clients WHERE id = NEW.client_id AND lifecycle = 'prospect') THEN
        RAISE EXCEPTION USING ERRCODE = 'AG400',
            MESSAGE = format('%s are only for clients. This organisation is still a prospect: win a deal first (or ask HQ to mark it as a client).', TG_ARGV[0]);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER trg_invoices_not_prospect BEFORE INSERT OR UPDATE OF client_id ON invoices
    FOR EACH ROW EXECUTE FUNCTION app_refuse_prospect('Invoices');
CREATE TRIGGER trg_stores_not_prospect BEFORE INSERT OR UPDATE OF client_id ON stores
    FOR EACH ROW EXECUTE FUNCTION app_refuse_prospect('Stores, store visits and work orders');
-- Fires after trg_financial_models_client (alphabetical), which fills client_id from the metadata.
CREATE TRIGGER trg_financial_models_not_prospect BEFORE INSERT OR UPDATE OF metadata ON financial_models
    FOR EACH ROW EXECUTE FUNCTION app_refuse_prospect('Financial plans');

-- Deals: Proposal / Won / Lost stages, next follow-up, outcome and the agreement drafted on Won.
ALTER TABLE deals DROP CONSTRAINT chk_deals_stage;
ALTER TABLE deals
    ADD CONSTRAINT chk_deals_stage CHECK (stage IN ('lead_ingest', 'proposal', 'proposal_sent', 'contract_negotiation', 'won', 'lost', 'ops_handoff')),
    ADD COLUMN next_follow_up DATE,
    ADD COLUMN won_at         TIMESTAMPTZ(3),
    ADD COLUMN lost_at        TIMESTAMPTZ(3),
    ADD COLUMN lost_reason    VARCHAR(500),
    ADD COLUMN agreement_id   UUID REFERENCES agreements (id) ON DELETE SET NULL;
UPDATE deals SET next_follow_up = COALESCE(due_date, CURRENT_DATE + 3) WHERE stage IN ('lead_ingest', 'proposal_sent', 'contract_negotiation');
CREATE INDEX idx_deals_follow_up ON deals (tenant_id, next_follow_up);

-- Versioned proposals: each version is a fixed document in the client room.
CREATE TABLE deal_proposals (
    id                 UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID           NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    deal_id            UUID           NOT NULL,
    version            INT            NOT NULL,
    status             VARCHAR(12)    NOT NULL DEFAULT 'draft',
    document_id        UUID           REFERENCES room_documents (id) ON DELETE SET NULL,
    client_room_id     UUID           REFERENCES digital_sales_rooms (id) ON DELETE SET NULL,
    price_list_id      UUID           REFERENCES price_lists (id) ON DELETE SET NULL,
    template_id        UUID           REFERENCES document_templates (id) ON DELETE SET NULL,
    lines              JSONB          NOT NULL DEFAULT '[]',
    offer_value        NUMERIC(14, 2) NOT NULL DEFAULT 0,
    sent_at            TIMESTAMPTZ(3),
    sent_by            UUID           REFERENCES users (id) ON DELETE SET NULL,
    emailed_to         VARCHAR(255),
    follow_up_date     DATE,
    created_by         UUID           REFERENCES users (id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_deal_proposals_deal FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_deal_proposals_version UNIQUE (deal_id, version),
    CONSTRAINT chk_deal_proposals_status CHECK (status IN ('draft', 'sent', 'superseded', 'accepted', 'declined'))
);
CREATE INDEX idx_deal_proposals_deal ON deal_proposals (tenant_id, deal_id);
ALTER TABLE deal_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_deal_proposals_policy ON deal_proposals FOR ALL
    USING (tenant_id = app_current_tenant() AND app_is_internal())
    WITH CHECK (tenant_id = app_current_tenant() AND app_is_internal());

-- Negotiation starts by itself when the client contact (not staff) opens or downloads the sent proposal, or comments in its room.
-- SECURITY DEFINER: the client contact who causes it cannot see deals (internal only).
CREATE OR REPLACE FUNCTION app_deal_negotiation_from_room() RETURNS TRIGGER
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d RECORD;
BEGIN
    IF app_access_scope() IS DISTINCT FROM 'external' THEN RETURN NULL; END IF;
    FOR d IN
        SELECT DISTINCT dl.id FROM deals dl JOIN deal_proposals p ON p.tenant_id = dl.tenant_id AND p.deal_id = dl.id AND p.status = 'sent'
         WHERE dl.tenant_id = NEW.tenant_id AND dl.stage = 'proposal_sent' AND p.client_room_id = NEW.dsr_id
           AND (NEW.activity_type = 'comment'
                OR (NEW.activity_type IN ('view', 'download') AND p.document_id::text = NEW.details->>'documentId'))
    LOOP
        UPDATE deals SET stage = 'contract_negotiation', updated_at = NOW() WHERE id = d.id;
        INSERT INTO deal_stage_changes (tenant_id, deal_id, from_stage, to_stage, changed_by)
             VALUES (NEW.tenant_id, d.id, 'proposal_sent', 'contract_negotiation', NULL);
    END LOOP;
    RETURN NULL;
END $$;
CREATE TRIGGER trg_dsr_activities_negotiation AFTER INSERT ON dsr_activities
    FOR EACH ROW WHEN (NEW.activity_type IN ('view', 'download', 'comment')) EXECUTE FUNCTION app_deal_negotiation_from_room();

-- Win chance per open stage (percent), for the weighted pipeline.
ALTER TABLE tenant_settings
    ADD COLUMN win_chances JSONB NOT NULL DEFAULT '{"lead_ingest": 10, "proposal": 25, "proposal_sent": 40, "contract_negotiation": 60}';

COMMIT;
