BEGIN;

-- Products: three-point explanation (why you need it, where it operates, how it works).
ALTER TABLE products
    ADD COLUMN why_needed    VARCHAR(1000),
    ADD COLUMN where_operates VARCHAR(1000),
    ADD COLUMN how_works     VARCHAR(1000);

-- Action plan: steps can span several days and can be done by both parties.
ALTER TABLE client_room_milestones
    ADD COLUMN start_date DATE,
    DROP CONSTRAINT chk_client_room_milestones_owner_side,
    ADD CONSTRAINT chk_client_room_milestones_owner_side CHECK (owner_side IN ('internal', 'client', 'both')),
    ADD CONSTRAINT chk_client_room_milestones_dates CHECK (start_date IS NULL OR due_date IS NULL OR start_date <= due_date);

DROP POLICY client_client_room_milestones_update_policy ON client_room_milestones;
CREATE POLICY client_client_room_milestones_update_policy ON client_room_milestones
    FOR UPDATE
    USING (
        tenant_id = app_current_tenant() AND owner_side IN ('client', 'both')
        AND EXISTS (
            SELECT 1 FROM digital_sales_rooms d
             WHERE d.tenant_id = client_room_milestones.tenant_id AND d.id = client_room_milestones.client_room_id
               AND d.status = 'active' AND app_is_external_client(d.client_id)
        )
    )
    WITH CHECK (tenant_id = app_current_tenant() AND owner_side IN ('client', 'both'));

COMMIT;
