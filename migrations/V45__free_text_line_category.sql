-- HUR-12.2: plan line category becomes free text (the two standard categories stay as suggestions).
ALTER TABLE financial_line_items DROP CONSTRAINT chk_financial_line_items_line_category;
ALTER TABLE financial_line_items ALTER COLUMN line_category TYPE VARCHAR(60);
ALTER TABLE financial_line_items ADD CONSTRAINT chk_financial_line_items_line_category CHECK (btrim(line_category) <> '');
