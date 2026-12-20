-- Workspace setup: planograms become an optional module (off in the Commercial cleaning preset),
-- and the agenda's daily capacity per rep (round stops / dedicated visits) is set per organisation.
ALTER TABLE tenant_settings
    DROP CONSTRAINT chk_tenant_settings_modules,
    ADD CONSTRAINT chk_tenant_settings_modules CHECK (disabled_modules <@ ARRAY['rackjobbing', 'rma', 'apparel', 'fleet', 'planograms']::TEXT[]),
    ADD COLUMN round_capacity     SMALLINT NOT NULL DEFAULT 12,
    ADD COLUMN dedicated_capacity SMALLINT NOT NULL DEFAULT 2,
    ADD CONSTRAINT chk_tenant_settings_capacity CHECK (round_capacity BETWEEN 1 AND 30 AND dedicated_capacity BETWEEN 1 AND 10);
