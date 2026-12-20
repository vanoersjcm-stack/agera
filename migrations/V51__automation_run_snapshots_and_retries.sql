-- V51: reliable automation runs (review A04–A06).
-- * A delayed step runs exactly as the automation was when the event fired: the step and the automation version are
--   stored on the run, so later edits never shift or swap a scheduled step.
-- * Turning an automation off cancels its scheduled steps (status 'cancelled'); a single scheduled step can be cancelled too.
-- * A failed step is retried with back-off (attempts, last_error) before it is marked failed.
BEGIN;

ALTER TABLE automations ADD COLUMN version INT NOT NULL DEFAULT 1;

ALTER TABLE automation_runs
    ADD COLUMN step               JSONB,
    ADD COLUMN automation_version INT,
    ADD COLUMN attempts           INT  NOT NULL DEFAULT 0,
    ADD COLUMN last_error         TEXT;

ALTER TABLE automation_runs DROP CONSTRAINT chk_automation_runs_status;
ALTER TABLE automation_runs ADD CONSTRAINT chk_automation_runs_status CHECK (status IN ('scheduled', 'done', 'skipped', 'failed', 'cancelled'));

-- Steps already scheduled keep the step they were scheduled for.
UPDATE automation_runs r SET step = a.steps -> r.step_index, automation_version = a.version
  FROM automations a WHERE a.id = r.automation_id AND r.status = 'scheduled';
UPDATE automation_runs r SET status = 'cancelled', detail = 'Automation turned off'
  FROM automations a WHERE a.id = r.automation_id AND r.status = 'scheduled' AND NOT a.active;

COMMIT;
