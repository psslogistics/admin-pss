-- Bounded operational telemetry: one row per independent scheduled job.
CREATE TABLE IF NOT EXISTS scheduled_job_status (
  job_key TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  last_started_at TEXT NOT NULL,
  last_finished_at TEXT,
  last_status TEXT NOT NULL CHECK (last_status IN ('running','succeeded','failed')),
  run_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0
);
