-- HUR-11: commercial columns on price list lines (all optional, existing lines keep working).
ALTER TABLE price_list_items
  ADD COLUMN commercial_model VARCHAR(30),
  ADD COLUMN target_suite VARCHAR(40),
  ADD COLUMN unit VARCHAR(40),
  ADD COLUMN billing_frequency VARCHAR(20),
  ADD COLUMN vat_rate NUMERIC(5, 2),
  ADD COLUMN valid_from DATE,
  ADD COLUMN description VARCHAR(1000);
ALTER TABLE price_list_items ADD CONSTRAINT chk_price_list_items_model CHECK (commercial_model IS NULL OR commercial_model IN
  ('saas_subscription', 'on_premise_perpetual', 'sla_maintenance', 'pre_install_setup', 'consultancy_field'));
ALTER TABLE price_list_items ADD CONSTRAINT chk_price_list_items_billing CHECK (billing_frequency IS NULL OR billing_frequency IN
  ('one_off', 'monthly', 'quarterly', 'yearly'));
ALTER TABLE price_list_items ADD CONSTRAINT chk_price_list_items_vat CHECK (vat_rate IS NULL OR (vat_rate >= 0 AND vat_rate <= 100));
