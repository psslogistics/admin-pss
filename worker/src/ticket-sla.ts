// Deadlines are persisted by the ticket insert/backfill as SQLite UTC datetime text.
// Keep the indexed range and batch limit so the scheduled sweep stays bounded.
export const OVERDUE_TICKET_SWEEP_SQL = `
UPDATE support_tickets
SET escalation_state = 'overdue', updated_at = CURRENT_TIMESTAMP
WHERE id IN (
  SELECT id
  FROM support_tickets
  WHERE escalation_state = 'normal'
    AND sla_due_at <= CURRENT_TIMESTAMP
    AND status NOT IN ('resolved', 'closed', 'escalated')
  ORDER BY sla_due_at
  LIMIT 100
)
`;
