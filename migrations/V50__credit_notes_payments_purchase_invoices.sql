-- V50: a complete financial ledger. Credit notes (a sent invoice is never cancelled, it is credited), payments per
-- invoice (partial payments and refunds), purchase invoices as the cost ledger, revenue types on invoice lines and a
-- purchase price on products. Existing data is kept: paid invoices get one backfilled payment, matched purchase orders
-- get their purchase invoice.
BEGIN;

-- Credit notes ---------------------------------------------------------------------------------------------------------
ALTER TABLE invoices ADD CONSTRAINT uq_invoices_tenant_id_id UNIQUE (tenant_id, id);
ALTER TABLE invoices
    ADD COLUMN kind                VARCHAR(12)  NOT NULL DEFAULT 'invoice',
    ADD COLUMN credited_invoice_id UUID,
    ADD COLUMN credit_reason       VARCHAR(255),
    ADD CONSTRAINT chk_invoices_kind CHECK (kind IN ('invoice', 'credit_note')),
    ADD CONSTRAINT chk_invoices_credit_link CHECK ((kind = 'credit_note') = (credited_invoice_id IS NOT NULL)),
    ADD CONSTRAINT fk_invoices_credited FOREIGN KEY (tenant_id, credited_invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX idx_invoices_credited ON invoices (tenant_id, credited_invoice_id) WHERE credited_invoice_id IS NOT NULL;

-- 'credited': an invoice that a credit note fully cancelled out before anything was paid.
ALTER TABLE invoices DROP CONSTRAINT chk_invoices_status;
ALTER TABLE invoices ADD CONSTRAINT chk_invoices_status CHECK (status IN ('draft', 'issued', 'paid', 'cancelled', 'credited'));

-- Number series per document kind: INV-YYYY-NNNN and CN-YYYY-NNNN.
ALTER TABLE invoice_sequences ADD COLUMN series VARCHAR(4) NOT NULL DEFAULT 'INV';
ALTER TABLE invoice_sequences DROP CONSTRAINT invoice_sequences_pkey;
ALTER TABLE invoice_sequences ADD PRIMARY KEY (tenant_id, series, year);

-- Invoice lines: more sources and the revenue type that drives Profit & loss.
ALTER TABLE invoice_lines DROP CONSTRAINT chk_invoice_lines_source;
ALTER TABLE invoice_lines ADD CONSTRAINT chk_invoice_lines_source
    CHECK (source_type IN ('agreement', 'store_visit', 'manual', 'field_order', 'purchase_order', 'rma_case', 'stock_claim', 'credit'));
ALTER TABLE invoice_lines
    ADD COLUMN revenue_type VARCHAR(10) NOT NULL DEFAULT 'service',
    ADD CONSTRAINT chk_invoice_lines_revenue_type CHECK (revenue_type IN ('service', 'product', 'rebilled', 'licence'));
UPDATE invoice_lines SET revenue_type = 'product' WHERE product_id IS NOT NULL;
CREATE INDEX idx_invoice_lines_source ON invoice_lines (tenant_id, source_type, source_id) WHERE source_id IS NOT NULL;

-- Payments -------------------------------------------------------------------------------------------------------------
CREATE TABLE invoice_payments (
    id          UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID           NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    invoice_id  UUID           NOT NULL,
    paid_on     DATE           NOT NULL,
    amount      NUMERIC(14, 2) NOT NULL,
    method      VARCHAR(15)    NOT NULL DEFAULT 'bank_transfer',
    reference   VARCHAR(100),
    created_by  UUID,
    created_at  TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_invoice_payments_invoice FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_invoice_payments_creator FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT chk_invoice_payments_amount CHECK (amount <> 0),
    CONSTRAINT chk_invoice_payments_method CHECK (method IN ('bank_transfer', 'direct_debit', 'card', 'cash', 'offset'))
);
CREATE INDEX idx_invoice_payments_invoice ON invoice_payments (tenant_id, invoice_id, paid_on);
CREATE INDEX idx_invoice_payments_date ON invoice_payments (tenant_id, paid_on);
INSERT INTO invoice_payments (tenant_id, invoice_id, paid_on, amount, method, reference)
SELECT tenant_id, id, paid_at::date, amount_excl_vat + vat_amount, 'bank_transfer', 'Recorded before V50'
  FROM invoices WHERE status = 'paid' AND amount_excl_vat + vat_amount > 0;

-- Purchase invoices (the cost ledger) ------------------------------------------------------------------------------------
CREATE TABLE purchase_invoices (
    id                UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         UUID           NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    supplier_id       UUID,
    supplier_name     VARCHAR(200)   NOT NULL,
    invoice_number    VARCHAR(60)    NOT NULL,
    invoice_date      DATE           NOT NULL,
    due_date          DATE,
    category          VARCHAR(5)     NOT NULL,
    cost_type         VARCHAR(15)    NOT NULL,
    description       VARCHAR(255),
    client_id         UUID,
    purchase_order_id UUID,
    amount_excl_vat   NUMERIC(14, 2) NOT NULL,
    vat_amount        NUMERIC(14, 2) NOT NULL DEFAULT 0,
    vat_rate          NUMERIC(5, 2),
    status            VARCHAR(5)     NOT NULL DEFAULT 'open',
    paid_on           DATE,
    created_by        UUID,
    created_at        TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_purchase_invoices_po UNIQUE (tenant_id, purchase_order_id),
    CONSTRAINT fk_purchase_invoices_supplier FOREIGN KEY (tenant_id, supplier_id) REFERENCES clients (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_purchase_invoices_client FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_purchase_invoices_po FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES purchase_orders (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_purchase_invoices_creator FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT chk_purchase_invoices_category CHECK (category IN ('cogs', 'opex')),
    CONSTRAINT chk_purchase_invoices_cost_type CHECK (cost_type IN ('goods', 'subcontracting', 'car_rental', 'apparel', 'pos_material', 'staff', 'housing', 'vehicles', 'it', 'marketing', 'travel', 'other')),
    CONSTRAINT chk_purchase_invoices_amounts CHECK (amount_excl_vat >= 0 AND vat_amount >= 0),
    CONSTRAINT chk_purchase_invoices_status CHECK (status IN ('open', 'paid')),
    CONSTRAINT chk_purchase_invoices_paid CHECK ((status = 'paid') = (paid_on IS NOT NULL)),
    CONSTRAINT chk_purchase_invoices_number CHECK (btrim(invoice_number) <> ''),
    CONSTRAINT chk_purchase_invoices_supplier_name CHECK (btrim(supplier_name) <> ''),
    CONSTRAINT chk_purchase_invoices_due CHECK (due_date IS NULL OR due_date >= invoice_date)
);
CREATE INDEX idx_purchase_invoices_date ON purchase_invoices (tenant_id, invoice_date);
CREATE INDEX idx_purchase_invoices_client ON purchase_invoices (tenant_id, client_id, invoice_date);
CREATE TRIGGER trg_purchase_invoices_updated_at BEFORE UPDATE ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO purchase_invoices (tenant_id, supplier_name, invoice_number, invoice_date, due_date, category, cost_type, description, client_id,
                               purchase_order_id, amount_excl_vat, vat_amount, vat_rate, created_by)
SELECT o.tenant_id, o.supplier_name, o.supplier_invoice_number, COALESCE(o.supplier_invoice_date, o.matched_at::date), NULL,
       CASE WHEN o.client_id IS NULL THEN 'opex' ELSE 'cogs' END,
       COALESCE((SELECT l.category FROM purchase_order_lines l WHERE l.purchase_order_id = o.id ORDER BY l.position LIMIT 1), 'other'),
       'Purchase order ' || o.po_number, o.client_id, o.id, o.supplier_invoice_amount, round(o.supplier_invoice_amount * 0.21, 2), 21, o.matched_by
  FROM purchase_orders o
 WHERE o.status IN ('matched', 'disputed') AND o.supplier_invoice_number IS NOT NULL AND o.supplier_invoice_amount IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['invoice_payments', 'purchase_invoices'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY tenant_%s_policy ON %I FOR ALL USING (tenant_id = app_current_tenant() AND app_is_internal()) WITH CHECK (tenant_id = app_current_tenant() AND app_is_internal())',
            t, t);
    END LOOP;
END $$;

-- Products: purchase price for cost of goods sold and RMA write-offs.
ALTER TABLE products
    ADD COLUMN cost_price NUMERIC(12, 2),
    ADD CONSTRAINT chk_products_cost_price CHECK (cost_price IS NULL OR cost_price >= 0);
UPDATE products SET cost_price = round(unit_price * 0.62, 2) WHERE cost_price IS NULL;

COMMIT;
