export function canReadProviderAccountPoliciesForPickup(input: {
  canReadProviderAccounts: boolean;
  canQuote: boolean;
  canCreatePickup: boolean;
}) {
  return input.canReadProviderAccounts || input.canQuote || input.canCreatePickup;
}

export function shapeProviderAccountsForPickup<T extends Record<string, unknown>>(rows: T[], pickupOnly: boolean) {
  if (!pickupOnly) return rows;
  return rows
    .filter((row) => row.eligible_for_pickup === true || (row.eligible_for_pickup === undefined && row.enabled === true))
    .map((row) => ({
      id: String(row.id ?? ""),
      provider: String(row.provider ?? ""),
      account_name: String(row.account_name ?? ""),
      enabled: true,
      ...(typeof row.eligible_for_pickup === "boolean" ? { eligible_for_pickup: row.eligible_for_pickup } : {}),
    }));
}
