-- HUR-14.2: agenda items can be a provisional hold until the organiser confirms them.
ALTER TABLE calendar_events DROP CONSTRAINT chk_calendar_events_status;
ALTER TABLE calendar_events ADD CONSTRAINT chk_calendar_events_status CHECK (status IN ('scheduled', 'provisional', 'cancelled'));
ALTER TABLE calendar_events ALTER COLUMN status TYPE VARCHAR(12);
