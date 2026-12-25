export type EmployeeProfilePatch = { display_name?: string; phone?: string };
export function verifiedEmployeeProfileWrite(expectedId: string, update: EmployeeProfilePatch, response: unknown): boolean {
  if (!response || typeof response !== "object" || Array.isArray(response)) return false;
  const row = response as Record<string, unknown>;
  if (row.id !== expectedId) return false;
  if (update.display_name !== undefined && row.display_name !== update.display_name) return false;
  if (update.phone !== undefined && (row.phone === null ? "" : row.phone) !== update.phone) return false;
  return true;
}
