-- Round 5: two scheduling models, the hours & travel rule, crew dispatch fields, store contact details and sector presets.
BEGIN;

-- Model A (round stop: time window, region route) or model B (dedicated visit: 1-2 a day, planned duration).
ALTER TABLE merchandising_visits
    ADD COLUMN visit_model     VARCHAR(10) NOT NULL DEFAULT 'round',
    ADD COLUMN window_start    TIME,
    ADD COLUMN window_end      TIME,
    ADD COLUMN planned_minutes SMALLINT,
    ADD CONSTRAINT chk_merchandising_visits_model CHECK (visit_model IN ('round', 'dedicated')),
    ADD CONSTRAINT chk_merchandising_visits_window CHECK ((window_start IS NULL) = (window_end IS NULL) AND (window_start IS NULL OR window_start < window_end)),
    ADD CONSTRAINT chk_merchandising_visits_minutes CHECK (planned_minutes IS NULL OR planned_minutes BETWEEN 5 AND 720);

-- Crew directory: operational dispatch fields.
ALTER TABLE merchandisers
    ADD COLUMN gender                VARCHAR(10),
    ADD COLUMN residence_country     VARCHAR(2),
    ADD COLUMN residence_region      VARCHAR(1),
    ADD COLUMN driving_licence_valid BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT chk_merchandisers_gender CHECK (gender IS NULL OR gender IN ('female', 'male', 'other')),
    ADD CONSTRAINT chk_merchandisers_residence_region CHECK (residence_region IS NULL OR residence_region IN ('N', 'O', 'Z', 'W', 'M'));

-- Store contact details for the pre-filled e-mail.
ALTER TABLE stores
    ADD COLUMN email VARCHAR(254),
    ADD COLUMN phone VARCHAR(40);

-- Organisation settings: sector preset (labels + optional modules) and the billable hours & travel rule.
CREATE TABLE tenant_settings (
    tenant_id          UUID        PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    sector_preset      VARCHAR(20) NOT NULL DEFAULT 'retail',
    disabled_modules   TEXT[]      NOT NULL DEFAULT '{}',
    bill_home_to_first BOOLEAN     NOT NULL DEFAULT false,
    bill_inter_store   BOOLEAN     NOT NULL DEFAULT true,
    bill_last_to_home  BOOLEAN     NOT NULL DEFAULT false,
    home_leg_minutes   SMALLINT    NOT NULL DEFAULT 30,
    paid_lunch         BOOLEAN     NOT NULL DEFAULT false,
    lunch_minutes      SMALLINT    NOT NULL DEFAULT 30,
    updated_by         UUID,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_tenant_settings_preset CHECK (sector_preset IN ('retail', 'b2b', 'cleaning')),
    CONSTRAINT chk_tenant_settings_modules CHECK (disabled_modules <@ ARRAY['rackjobbing', 'rma', 'apparel', 'fleet']::TEXT[]),
    CONSTRAINT chk_tenant_settings_minutes CHECK (home_leg_minutes BETWEEN 0 AND 240 AND lunch_minutes BETWEEN 0 AND 120)
);
ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_tenant_settings_policy ON tenant_settings FOR ALL
    USING (tenant_id = app_current_tenant() AND app_is_internal())
    WITH CHECK (tenant_id = app_current_tenant() AND app_is_internal());

COMMIT;
