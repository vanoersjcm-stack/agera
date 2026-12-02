-- Agera Suite - V48: RetailPower Client › Partner › Chain › Store, and structured addresses (street, house no., suite/unit, postal code, city, country).

BEGIN;

-- Partners are third parties of their own category.
ALTER TABLE clients DROP CONSTRAINT chk_clients_entity_category;
ALTER TABLE clients ADD CONSTRAINT chk_clients_entity_category CHECK (entity_category IN (
    'client', 'vendor_client', 'vendor_non_client', 'vendor_prospect', 'accountant', 'notary', 'lawyer', 'consultant',
    'shareholder', 'bank', 'insurer', 'agent', 'distributor', 'landlord', 'tenant', 'office_outfitter', 'sister_company',
    'subsidiary', 'office_supplier', 'apparel_supplier', 'apparel_printer', 'taxi_company', 'telecom_domain_provider', 'private',
    'doctor', 'hospital', 'fire_department', 'emergency_112_191', 'police', 'cleaning_supplier', 'packaging_supplier',
    'car_rental', 'apparel_merchandiser', 'catering', 'custom', 'partner'));

ALTER TABLE clients
    ADD COLUMN street             VARCHAR(200),
    ADD COLUMN house_number       VARCHAR(20),
    ADD COLUMN suite_number       VARCHAR(20),
    ADD COLUMN postal_code        VARCHAR(20),
    ADD COLUMN default_partner_id UUID,
    ADD CONSTRAINT fk_clients_default_partner FOREIGN KEY (tenant_id, default_partner_id)
        REFERENCES clients (tenant_id, id) ON DELETE SET NULL (default_partner_id);

ALTER TABLE stores
    ADD COLUMN street       VARCHAR(200),
    ADD COLUMN house_number VARCHAR(20),
    ADD COLUMN suite_number VARCHAR(20),
    ADD COLUMN chain_id     UUID,
    ADD COLUMN partner_id   UUID,
    ADD CONSTRAINT fk_stores_chain FOREIGN KEY (tenant_id, chain_id) REFERENCES clients (tenant_id, id) ON DELETE SET NULL (chain_id),
    ADD CONSTRAINT fk_stores_partner FOREIGN KEY (tenant_id, partner_id) REFERENCES clients (tenant_id, id) ON DELETE SET NULL (partner_id);

-- Backfill: "Kerkstraat 12a" -> Kerkstraat / 12 / a. Anything that does not parse stays whole in street (no data loss).
UPDATE clients c SET street = COALESCE(p.m[1], btrim(c.address)), house_number = p.m[2], suite_number = NULLIF(p.m[3], '')
  FROM (SELECT id, regexp_match(btrim(address), '^(.*[^\s,])[\s,]+(\d{1,5})\s*[-/]?\s*([A-Za-z]{1,3}|\d{1,4}[A-Za-z]?)?$') AS m
          FROM clients WHERE address IS NOT NULL AND btrim(address) <> '') p
 WHERE c.id = p.id;
UPDATE stores s SET street = COALESCE(p.m[1], btrim(s.address)), house_number = p.m[2], suite_number = NULLIF(p.m[3], '')
  FROM (SELECT id, regexp_match(btrim(address), '^(.*[^\s,])[\s,]+(\d{1,5})\s*[-/]?\s*([A-Za-z]{1,3}|\d{1,4}[A-Za-z]?)?$') AS m
          FROM stores WHERE address IS NOT NULL AND btrim(address) <> '') p
 WHERE s.id = p.id;

-- Until now the store's client was also its chain.
UPDATE stores SET chain_id = client_id WHERE client_id IS NOT NULL;

-- address becomes the one-line form of the parts, so letters, ManyMail and exports keep working.
ALTER TABLE clients DROP COLUMN address;
ALTER TABLE clients ADD COLUMN address VARCHAR(255) GENERATED ALWAYS AS (
    NULLIF(btrim(COALESCE(street, '') || COALESCE(' ' || house_number, '') || COALESCE(' ' || suite_number, '')), '')) STORED;
ALTER TABLE stores DROP COLUMN address;
ALTER TABLE stores ADD COLUMN address VARCHAR(255) GENERATED ALWAYS AS (
    NULLIF(btrim(COALESCE(street, '') || COALESCE(' ' || house_number, '') || COALESCE(' ' || suite_number, '')), '')) STORED;

CREATE INDEX idx_stores_tenant_postal ON stores (tenant_id, postal_code);
CREATE INDEX idx_stores_tenant_partner ON stores (tenant_id, partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX idx_stores_tenant_chain ON stores (tenant_id, chain_id) WHERE chain_id IS NOT NULL;

COMMIT;
