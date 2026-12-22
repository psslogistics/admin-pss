-- Persistent email report schedules; all new records are paused by default.
CREATE TABLE IF NOT EXISTS report_email_schedules (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, client_id TEXT NOT NULL,
 recipient_email TEXT NOT NULL, frequency TEXT NOT NULL CHECK(frequency IN ('daily','weekly','monthly')),
 local_time TEXT NOT NULL, time_zone TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'paused' CHECK(state IN ('paused','active','needs_review')),
 next_run_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, request_key TEXT NOT NULL,
 UNIQUE(owner_user_id,client_id,recipient_email,frequency,local_time,time_zone),
 UNIQUE(owner_user_id,request_key)
);
CREATE INDEX IF NOT EXISTS report_email_due ON report_email_schedules(state,next_run_at);
CREATE INDEX IF NOT EXISTS report_email_owner_client ON report_email_schedules(owner_user_id,client_id);
CREATE TABLE IF NOT EXISTS report_email_runs (
 id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL REFERENCES report_email_schedules(id), occurrence_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('claimed','sending','sent','blocked','needs_review')),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, row_count INTEGER, provider_message_id TEXT, reason_code TEXT,
 UNIQUE(schedule_id,occurrence_at)
);
CREATE INDEX IF NOT EXISTS report_email_run_latest ON report_email_runs(schedule_id,occurrence_at DESC);
CREATE INDEX IF NOT EXISTS report_email_run_stale ON report_email_runs(state,updated_at);
