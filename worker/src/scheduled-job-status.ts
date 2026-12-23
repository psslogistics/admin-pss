export const SCHEDULED_JOBS = [
  { key: "support_sla", label: "Support ticket SLA sweep", schedule: "*/5 * * * *" },
  { key: "shipment_maintenance", label: "Shipment maintenance", schedule: "*/5 * * * *" },
  { key: "report_email_dispatch", label: "Report email dispatch sweep (not delivery confirmation)", schedule: "*/5 * * * *" },
] as const;

const STAGED_CLEANUP_JOB={key:"staged_invoice_cleanup",label:"Temporary invoice cleanup (optional retention gate)",schedule:"*/5 * * * *"} as const;
type JobKey = (typeof SCHEDULED_JOBS)[number]["key"] | typeof STAGED_CLEANUP_JOB.key;
type JobRow = {
  job_key: string; last_started_at: string; last_finished_at: string | null;
  last_status: "running" | "succeeded" | "failed";
  run_count: number; success_count: number; failure_count: number;
};

const START_SQL = `INSERT INTO scheduled_job_status
(job_key, run_id, scheduled_at, last_started_at, last_status, run_count)
VALUES (?, ?, ?, ?, 'running', 1)
ON CONFLICT(job_key) DO UPDATE SET run_id=excluded.run_id,
scheduled_at=excluded.scheduled_at, last_started_at=excluded.last_started_at,
last_finished_at=NULL, last_status='running', run_count=run_count+1
WHERE excluded.scheduled_at > scheduled_job_status.scheduled_at`;
const FINISH_SQL = `UPDATE scheduled_job_status SET last_finished_at=?, last_status=?,
success_count=success_count+?, failure_count=failure_count+?
WHERE job_key=? AND run_id=? AND last_status='running'`;

// Monitoring must never stop or retry a business job. An overlapping older
// completion cannot change the newer run's state. Counters describe observed
// runs/completions only; they are not a delivery or shipment success metric.
export async function observeScheduledJob(db: D1Database, key: JobKey, scheduledAt: number, task: () => Promise<unknown>) {
  const runId = crypto.randomUUID();
  try {
    await db.prepare(START_SQL).bind(key, runId, scheduledAt, new Date().toISOString()).run();
  } catch { console.warn("Scheduled-job telemetry start unavailable", key); }
  let status: "succeeded" | "failed" = "failed";
  try {
    const result = await task();
    status = "succeeded";
    return result;
  } finally {
    try {
      await db.prepare(FINISH_SQL).bind(new Date().toISOString(), status, Number(status === "succeeded"), Number(status === "failed"), key, runId).run();
    } catch { console.warn("Scheduled-job telemetry finish unavailable", key); }
  }
}

export async function readScheduledJobs(db: D1Database) {
  const { results } = await db.prepare("SELECT job_key,last_started_at,last_finished_at,last_status,run_count,success_count,failure_count FROM scheduled_job_status WHERE job_key IN ('support_sla','shipment_maintenance','report_email_dispatch','staged_invoice_cleanup')").all<JobRow>();
  const jobs=results.some(row=>row.job_key===STAGED_CLEANUP_JOB.key)?[...SCHEDULED_JOBS,STAGED_CLEANUP_JOB]:SCHEDULED_JOBS;
  return jobs.map(job => {
    const row = results.find(item => item.job_key === job.key);
    return { ...job, last_started_at: row?.last_started_at ?? null, last_finished_at: row?.last_finished_at ?? null, last_status: row?.last_status ?? null, run_count: row?.run_count ?? 0, success_count: row?.success_count ?? 0, failure_count: row?.failure_count ?? 0 };
  });
}
