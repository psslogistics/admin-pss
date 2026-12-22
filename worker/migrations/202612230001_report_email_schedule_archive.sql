-- Retirement preserves schedule identity, request key and each original occurrence.
ALTER TABLE report_email_schedules ADD COLUMN archived_at INTEGER
 CHECK(archived_at IS NULL OR (state='paused' AND next_run_at IS NULL));
CREATE INDEX IF NOT EXISTS report_email_owner_client_archive ON report_email_schedules(owner_user_id,client_id,archived_at);
