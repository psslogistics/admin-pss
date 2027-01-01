export type ProviderWeightSnapshot = { measuredKg: number | null; chargeableKg: number | null };

const positiveWeight = (value: unknown): number => {
  if (typeof value !== "number" && typeof value !== "string") return 0;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

// The original chargeable booking weight already incorporates the specific
// contractual minimum, actual weight and booked volumetric weight/divisor.
// Keep its full precision (rounding it upwards can create an artificial debit).
// Historical records without this evidence must not inherit an invented floor.
export function originalBookedWeightKg(initial: unknown, originalBreakdown: unknown): number {
  const recorded = positiveWeight(initial);
  if (recorded) return recorded;
  if (typeof originalBreakdown !== "string") return 0;
  try { return positiveWeight(JSON.parse(originalBreakdown)?.chargeableWeightKg); }
  catch { return 0; }
}

export function effectiveShipmentWeightKg(declaredKg: number, providerKg: number | null, bookedWeightKg = 0) {
  const observed = Math.max(positiveWeight(declaredKg), positiveWeight(providerKg));
  return Math.max(positiveWeight(bookedWeightKg), Number(observed.toFixed(3)));
}

const providerWeightKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

const providerWeightNumber = (value: unknown, key = ""): number | null => {
  let raw: unknown = value;
  const units: string[] = [];
  const fieldUnit = providerWeightKey(key).match(/weight(kg|kilograms?|g|gms?|grams?)$/)?.[1];
  if (fieldUnit) units.push(fieldUnit);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const object = raw as Record<string, unknown>;
    const field = ["value", "amount", "weight", "value_kg", "kg", "grams", "g"].find(k => object[k] != null);
    if (!field) return null;
    raw = object[field];
    if (["value_kg", "kg", "grams", "g"].includes(field)) units.push(field === "value_kg" ? "kg" : field);
    if (object.unit ?? object.uom) units.push(String(object.unit ?? object.uom));
  }
  if (typeof raw === "string") {
    const match = raw.trim().match(/^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*([a-z]*)$/i);
    if (!match) return null;
    raw = Number(match[1].replace(/,/g, ""));
    if (match[2]) units.push(match[2]);
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  const factors = units.map(unit => /^(?:kgs?|kilogrammes?|kilograms?)$/i.test(unit.trim()) ? 1
    : /^(?:g|gms?|grammes?|grams?)$/i.test(unit.trim()) ? 1000 : 0);
  if (factors.includes(0) || new Set(factors).size > 1) return null;
  // Preserve the legacy heuristic only for genuinely unitless carrier data.
  const normalized = Number((raw / (factors[0] ?? (raw > 1000 ? 1000 : 1))).toFixed(3));
  return normalized > 0 && normalized < 100000 ? normalized : null;
};

export function findProviderWeight(value: unknown, depth = 0): ProviderWeightSnapshot {
  if (depth > 10 || value === null || value === undefined) return { measuredKg: null, chargeableKg: null };
  // Delhivery's B2B surfaces use more than one name for the same concepts:
  // dead/actual/total/package weight is the measured shipment weight, while
  // chargeable/billed/freight weight is the provider's billable weight. Keep
  // these aliases explicit so an unrelated numeric field cannot be mistaken
  // for a courier weight.
  const measuredKeys = new Set([
    "actualweight", "actualweightkg", "capturedweight", "capturedweightkg",
    "measuredweight", "measuredweightkg", "shipmentweight", "shipmentweightkg",
    "weightcaptured", "weightcapturedkg", "deadweight", "deadweightkg",
    "totalweight", "totalweightkg", "packageweight", "packageweightkg",
  ]);
  const chargeableKeys = new Set([
    "chargeableweight", "chargeableweightkg", "billableweight", "billableweightkg",
    "courierbilledweight", "courierbilledweightkg", "billedweight", "billedweightkg",
    "chargedweight", "chargedweightkg", "freightweight", "freightweightkg",
  ]);
  let measuredKg: number | null = null;
  let chargeableKg: number | null = null;
  const walk = (node: unknown, level: number) => {
    if (level > 10 || node === null || node === undefined || (measuredKg !== null && chargeableKg !== null)) return;
    if (Array.isArray(node)) { for (const item of node) walk(item, level + 1); return; }
    if (typeof node !== "object") return;
    const object = node as Record<string, unknown>;
    for (const [key, candidate] of Object.entries(object)) {
      const normalized = providerWeightKey(key);
      if (chargeableKg === null && (chargeableKeys.has(normalized) || /(?:chargeable|billable|courierbilled|billed|charged|freight)weight(?:kg|kilograms?|grams?|gms?|g)?$/.test(normalized))) chargeableKg = providerWeightNumber(candidate, key);
      if (measuredKg === null && (measuredKeys.has(normalized) || /(?:actual|captured|measured|shipment|dead|total|package)weight(?:kg|kilograms?|grams?|gms?|g)?$/.test(normalized))) measuredKg = providerWeightNumber(candidate, key);
      // Some Delhivery details expose only `Weight`; treat it as measured, never
      // as the courier-billed weight when an explicit billable field is absent.
      if (measuredKg === null && normalized === "weight") measuredKg = providerWeightNumber(candidate, key);
      // Do not re-read a weight object's quantity without its unit.
      if (candidate && typeof candidate === "object" && !/weight(?:kg|kilograms?|grams?|gms?|g)?$/.test(normalized)) walk(candidate, level + 1);
    }
  };
  walk(value, depth);
  return { measuredKg, chargeableKg };
}
