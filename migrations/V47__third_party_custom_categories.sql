-- HUR-13: "+ Add a category" for third parties: entity_category 'custom' carries its own name in custom_category.
ALTER TABLE clients ADD COLUMN custom_category VARCHAR(60);
ALTER TABLE clients DROP CONSTRAINT chk_clients_entity_category;
ALTER TABLE clients ADD CONSTRAINT chk_clients_entity_category CHECK (entity_category IN (
    'client', 'vendor_client', 'vendor_non_client', 'vendor_prospect', 'accountant', 'notary', 'lawyer', 'consultant',
    'shareholder', 'bank', 'insurer', 'agent', 'distributor', 'landlord', 'tenant', 'office_outfitter', 'sister_company',
    'subsidiary', 'office_supplier', 'apparel_supplier', 'apparel_printer', 'taxi_company', 'telecom_domain_provider', 'private',
    'doctor', 'hospital', 'fire_department', 'emergency_112_191', 'police', 'cleaning_supplier', 'packaging_supplier',
    'car_rental', 'apparel_merchandiser', 'catering', 'custom'));
ALTER TABLE clients ADD CONSTRAINT chk_clients_custom_category CHECK (
    (entity_category = 'custom') = (custom_category IS NOT NULL AND btrim(custom_category) <> ''));
