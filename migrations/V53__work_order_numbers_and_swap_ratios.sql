-- Work orders get a readable number per organisation (shown as WO-0001), assigned automatically on insert.
ALTER TABLE work_orders ADD COLUMN number INTEGER;

UPDATE work_orders w SET number = n.rn
  FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS rn FROM work_orders) n
 WHERE n.id = w.id;

ALTER TABLE work_orders ALTER COLUMN number SET NOT NULL;
ALTER TABLE work_orders ADD CONSTRAINT uq_work_orders_tenant_number UNIQUE (tenant_id, number);

CREATE OR REPLACE FUNCTION work_orders_assign_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('work_orders_number:' || NEW.tenant_id::text));
    SELECT COALESCE(max(number), 0) + 1 INTO NEW.number FROM work_orders WHERE tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_work_orders_number BEFORE INSERT ON work_orders
  FOR EACH ROW EXECUTE FUNCTION work_orders_assign_number();

-- Rackjobbing: how picked-up stock is replaced (1:1, 1:2, 2:3, de-stock only, de-stock and re-stock).
ALTER TABLE rackjob_checks ADD COLUMN swap_ratio VARCHAR(20) NOT NULL DEFAULT '1:1'
  CONSTRAINT chk_rackjob_checks_swap_ratio CHECK (swap_ratio IN ('1:1', '1:2', '2:3', 'destock', 'destock_restock'));
