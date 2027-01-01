import type { ChargeRule } from "./pricing-engine";

export const CLIENT_CHARGE_PREFIX = "manual_client_charge:";
export function courierChargePrefix(scope: string) {
  return CLIENT_CHARGE_PREFIX + encodeURIComponent(scope.trim().toUpperCase().replace(/\s+/g, " ")) + ":";
}
export const COURIER_GST_CODE = "gst_percent";
export const COURIER_MIN_WEIGHT_CODE = "minimum_weight";
export const COURIER_DIVISOR_CODE = "volumetric_divisor";
export const COLOADER_WAREHOUSE_PREFIX = "coloader_warehouse:";
export const SOURCE_REVIEW_RULES = ["docket","fuel","minimum_freight","fm","oda","fov","rov","owner_risk","carrier_risk","rto","green_tax","cod_fee","appointment_delivery","csd_army_mall"] as const;
export const RISK_CODES = ["carrier_risk", "owner_risk", "rov"] as const;

type RuleRow = { code: string; label: unknown; calculation_type: unknown; basis: unknown; value: unknown; minimum?: unknown; maximum?: unknown; minimum_value?: unknown; maximum_value?: unknown; enabled?: unknown; marker?: unknown; condition?: unknown; display_order?: unknown };
const kinds = new Set(["fixed", "per_kg", "percent", "minimum", "maximum"]);
const bases = new Set(["freight", "freight_plus_docket", "invoice_value", "chargeable_weight", "subtotal"]);
const validAmount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000_000;

export function validateClientChargeOverrides(input: unknown): RuleRow[] | null {
  if (!Array.isArray(input) || input.length > 60) return null;
  const seen = new Set<string>();
  for (const row of input as RuleRow[]) {
    if (!row || typeof row !== "object" || typeof row.code !== "string" || !/^[a-z][a-z0-9_]{1,47}$/.test(row.code) || ["freight", "gst", "oda_client_minimum_override", COURIER_GST_CODE, COURIER_MIN_WEIGHT_CODE, COURIER_DIVISOR_CODE].includes(row.code) || seen.has(row.code)) return null;
    if (typeof row.label !== "string" || !row.label.trim() || row.label.length > 100 || !kinds.has(String(row.calculation_type)) || !bases.has(String(row.basis)) || !validAmount(row.value)) return null;
    if ((row.minimum != null && !validAmount(row.minimum)) || (row.maximum != null && !validAmount(row.maximum)) || (validAmount(row.minimum) && validAmount(row.maximum) && row.minimum > row.maximum)) return null;
    if (row.enabled !== true && row.enabled !== false) return null;
    if (row.condition != null && !["oda_or_opa", "oda_pickup_only", "oda_destination_only", "rto", "cod_or_to_pay", "cod_only", "to_pay_only", "delivery_delhi", "appointment_delivery", "csd_army_mall", "csd_army_only", "mall_only", "coloader_pickup", "all_coloader_pickups"].includes(String(row.condition))) return null;
    if (row.condition === "csd_army_only" && row.code !== "csd_army_delivery" || row.condition === "mall_only" && row.code !== "mall_delivery") return null;
    if (row.condition === "all_coloader_pickups" && (row.code !== "fm" || row.calculation_type !== "per_kg" || row.basis !== "chargeable_weight")) return null;
    if (row.condition === "coloader_pickup" && (row.code !== "fm" || row.calculation_type !== "per_kg")) return null;
    if (row.code === "minimum_freight" && (row.calculation_type !== "minimum" || row.minimum != null || row.maximum != null || row.condition != null)) return null;
    if ((row.condition === "oda_pickup_only" || row.condition === "oda_destination_only") && row.code !== "oda") return null;
    if (row.code === "oda" && row.condition != null && !["oda_or_opa","oda_pickup_only","oda_destination_only"].includes(String(row.condition))) return null;
    if (row.code === "oda" && row.calculation_type !== "per_kg" && row.calculation_type !== "fixed") return null;
    if (RISK_CODES.some(code => code === row.code) && !["fixed", "percent"].includes(String(row.calculation_type))) return null;
    seen.add(row.code);
  }
  return input;
}

export function resolveClientChargeOverrides(base: ChargeRule[], stored: ChargeRule[], options: { insurance: boolean; carrier: boolean; contract: boolean; reverse: boolean; account?: string }) {
  const prefix = options.account ? courierChargePrefix(options.account) : null;
  const overrides = stored.filter(rule => prefix ? rule.code.startsWith(prefix) : rule.code.startsWith(CLIENT_CHARGE_PREFIX) && !rule.code.slice(CLIENT_CHARGE_PREFIX.length).includes(":")).map(rule => ({ ...rule, code: rule.code.slice((prefix ?? CLIENT_CHARGE_PREFIX).length) }));
  const gstPercent = overrides.find(rule => rule.code === COURIER_GST_CODE)?.value;
  const minimumWeight = overrides.find(rule => rule.code === COURIER_MIN_WEIGHT_CODE)?.value;
  const volumetricDivisor = overrides.find(rule => rule.code === COURIER_DIVISOR_CODE)?.value;
  const coloaderWarehouseIds = overrides.filter(rule => rule.code.startsWith(COLOADER_WAREHOUSE_PREFIX)).map(rule => rule.code.slice(COLOADER_WAREHOUSE_PREFIX.length));
  const chargeOverrides = overrides.filter(rule => !rule.code.startsWith(COLOADER_WAREHOUSE_PREFIX) && ![COURIER_GST_CODE, COURIER_MIN_WEIGHT_CODE, COURIER_DIVISOR_CODE].includes(rule.code));
  const byCode = new Map(chargeOverrides.map(rule => [rule.code, rule]));
  const min = byCode.get("minimum_freight");
  const riskCode = options.carrier ? "carrier_risk" : "owner_risk";
  const configuredRisk = byCode.has(riskCode);
  const configuredRov = byCode.has("rov");
  const applicable = chargeOverrides.filter(rule => {
    if (options.contract && rule.code === "owner_risk") return options.reverse;
    if (rule.code === riskCode) return options.insurance;
    if (rule.code === "carrier_risk" || rule.code === "owner_risk") return false;
    if (rule.code === "rov") return options.contract || options.insurance;
    return true;
  });
  const displaced = new Set(chargeOverrides.map(rule => rule.code));
  return {
    rules: [...base.filter(rule => !rule.code.startsWith(CLIENT_CHARGE_PREFIX) && !displaced.has(rule.code)), ...applicable],
    odaRule: byCode.get("oda"),
    configuredRisk,
    configuredOwnerRisk: byCode.has("owner_risk"),
    hasOverrides: overrides.length > 0,
    gstPercent,
    minimumWeight,
    volumetricDivisor,
    coloaderWarehouseIds,
    configuredRov,
    // Disabling a client's floor explicitly is different from using its default.
    explicitMinimum: min ? (min.enabled === false ? 0 : min.value) : undefined,
  };
}
