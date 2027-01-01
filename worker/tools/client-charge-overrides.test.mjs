import assert from "node:assert/strict";
import test from "node:test";
import { CLIENT_CHARGE_PREFIX as prefix, courierChargePrefix, resolveClientChargeOverrides, validateClientChargeOverrides } from "../src/client-charge-overrides.ts";
import { calculatePssRate, usesStandardB2BFreightFloor } from "../src/pricing-engine.ts";

const base = [
  { code: "docket", label: "Docket", kind: "fixed", value: 50, displayOrder: 10 },
  { code: "fuel", label: "Fuel", kind: "percent", value: 10, basis: "freight_plus_docket", displayOrder: 20 },
  { code: "minimum_freight", label: "Minimum", kind: "minimum", value: 350, basis: "freight_plus_docket", displayOrder: 60 },
];
const settings = { insurance: true, carrier: true, contract: false, reverse: false };
const rate = { account: "other", originZoneOverride: "N1", destinationZoneOverride: "N1", actualWeightKg: 20, rateMatrix: { "N1->N1": 10 }, gstPercent: 18 };
const rule = (code, kind, value, displayOrder, extra = {}) => ({ code: prefix + code, label: code, kind, value, displayOrder, ...extra });
const charges = result => Object.fromEntries(result.lines.map(line => [line.code, line.amount]));

test("only the selected version's charges change, not the lane or default", () => {
  const selected = resolveClientChargeOverrides(base, [
    rule("docket", "fixed", 70, 10),
    rule("fuel", "percent", 20, 20, { basis: "freight_plus_docket" }),
    rule("minimum_freight", "minimum", 400, 60),
    rule("fm", "per_kg", 2, 30),
    rule("oda", "per_kg", 1, 40, { minimum: 620, condition: "oda_or_opa" }),
    rule("packing", "fixed", 25, 100),
  ], settings);
  const result = calculatePssRate({ ...rate, chargeRules: selected.rules, clientFreightFuelFloor: selected.explicitMinimum, oda: true });
  assert.deepEqual(charges(result), { freight: 200, docket: 70, fuel: 54, minimum_freight: 76, fm: 40, oda: 620, packing: 25, gst: 195.3 });
  const normal = calculatePssRate({ ...rate, chargeRules: base, useStandardFreightFloor: usesStandardB2BFreightFloor(base) });
  assert.deepEqual(charges(normal), { freight: 200, docket: 50, fuel: 25, minimum_freight: 75, gst: 63 });
});

test("explicitly disabled floor and opted-out insurance remain separate from inherited charges", () => {
  const stored = [rule("minimum_freight", "minimum", 350, 60, { enabled: false }), rule("carrier_risk", "fixed", 60, 80)];
  const omitted = resolveClientChargeOverrides(base, stored, { ...settings, insurance: false });
  assert.equal(omitted.explicitMinimum, 0);
  const result = calculatePssRate({ ...rate, clientFreightFuelFloor: omitted.explicitMinimum, chargeRules: omitted.rules });
  assert.deepEqual(charges(result), { freight: 200, docket: 50, fuel: 25, gst: 49.5 });
  assert.equal(omitted.configuredRisk, true);
});
test("validates input, blocks system rules, and keeps non-selected risk out", () => {
  const sample = { code: "handling", label: "Handling", value: 40, calculation_type: "fixed", basis: "freight", enabled: true };
  assert.ok(validateClientChargeOverrides([sample]));
  for (const bad of [null, [null], [sample, sample], [{ ...sample, code: "freight" }], [{ ...sample, minimum: 45, maximum: 30 }], [{ ...sample, value: -1 }]]) assert.equal(validateClientChargeOverrides(bad), null);
  const stored = [rule("carrier_risk", "fixed", 80, 80), rule("owner_risk", "fixed", 40, 80)];
  const owner = resolveClientChargeOverrides(base, stored, { ...settings, carrier: false });
  assert.equal(owner.rules.find(r => r.code === "owner_risk").value, 40);
  assert.equal(owner.rules.some(r => r.code === "carrier_risk"), false);
});

test("a second courier cannot inherit the first courier's prices, tax, or minimum kilograms", () => {
  const a = courierChargePrefix("PSSLOGISTICS10 B2BC");
  const b = courierChargePrefix("PSSCHANDIGARHCARGO6 B2BC");
  const stored = [
    { code: a + "docket", label: "10 CFT docket", kind: "fixed", value: 75 },
    { code: b + "docket", label: "6 CFT docket", kind: "fixed", value: 100 },
    { code: a + "gst_percent", label: "GST", kind: "fixed", value: 18, enabled: false },
    { code: a + "minimum_weight", label: "Min", kind: "fixed", value: 25, enabled: false },
  ];
  const first = resolveClientChargeOverrides(base, stored, { ...settings, account: "psslogistics10  b2bc" });
  const second = resolveClientChargeOverrides(base, stored, { ...settings, account: "PSSCHANDIGARHCARGO6 B2BC" });
  const untouched = resolveClientChargeOverrides(base, stored, { ...settings, account: "UNRELATED" });
  assert.equal(first.rules.find(rule => rule.code === "docket").value, 75);
  assert.equal(second.rules.find(rule => rule.code === "docket").value, 100);
  assert.equal(untouched.rules.find(rule => rule.code === "docket").value, 50);
  assert.equal(first.gstPercent, 18);
  assert.equal(first.minimumWeight, 25);
  assert.equal(second.gstPercent, undefined);
  assert.equal(second.minimumWeight, undefined);
});

test("COD and Delhi-specific charges are not charged on ordinary prepaid routes", () => {
  const conditionals = [
    { code: "cod_fee", label: "COD", kind: "fixed", value: 100, condition: "cod_or_to_pay" },
    { code: "green_tax", label: "Green tax", kind: "per_kg", value: 0.5, minimum: 50, condition: "delivery_delhi" },
  ];
  const ordinary = charges(calculatePssRate({ ...rate, destinationState: "Uttar Pradesh", chargeRules: conditionals }));
  assert.equal(ordinary.cod_fee, undefined);
  assert.equal(ordinary.green_tax, undefined);
  const applicable = charges(calculatePssRate({ ...rate, destinationState: "Delhi", codOrToPay: true, chargeRules: conditionals }));
  assert.equal(applicable.cod_fee, 100);
  assert.equal(applicable.green_tax, 50);
});

test("special delivery is opt-in and uses its own per-LR or per-kg minimum", () => {
  const rules = [
    { code: "appointment_delivery", label: "Appointment", kind: "per_kg", value: 3, minimum: 500, condition: "appointment_delivery" },
    { code: "csd_army_mall", label: "Special delivery", kind: "fixed", value: 5, minimum: 700, condition: "csd_army_mall" },
  ];
  const normal = charges(calculatePssRate({ ...rate, chargeRules: rules }));
  assert.equal(normal.appointment_delivery, undefined);
  assert.equal(normal.csd_army_mall, undefined);
  const appointment = charges(calculatePssRate({ ...rate, chargeRules: rules, appointmentDelivery: true }));
  assert.equal(appointment.appointment_delivery, 500);
  assert.equal(appointment.csd_army_mall, undefined);
  const special = charges(calculatePssRate({ ...rate, actualWeightKg: 200, chargeRules: rules, appointmentDelivery: true, csdArmyMall: true }));
  assert.equal(special.appointment_delivery, 600);
  assert.equal(special.csd_army_mall, 700);
});

test("COD-only Delivery X rule leaves legacy COD / To-pay behavior intact", () => {
  const amounts = (condition, payment) => charges(calculatePssRate({
    ...rate, codOnly: payment === "cod", codOrToPay: payment !== "prepaid",
    chargeRules: [{ code: "cod_fee", label: "COD", kind: "fixed", value: 100, condition }],
  }));
  assert.equal(amounts("cod_only", "cod").cod_fee, 100);
  assert.equal(amounts("cod_only", "to_pay").cod_fee, undefined);
  assert.equal(amounts("cod_only", "prepaid").cod_fee, undefined);
  assert.equal(amounts("cod_or_to_pay", "to_pay").cod_fee, 100);
});

test("Every forward pickup gets the scoped first mile once, no RTO or foreign rate leak",()=>{
  const account="SYNTHETIC 6";
  const fm={code:courierChargePrefix(account)+"fm",kind:"per_kg",value:1,minimum:50,label:"FM",condition:"all_coloader_pickups",basis:"chargeable_weight",enabled:true};
  const rules=resolveClientChargeOverrides([...base,{code:"fm",label:"old",kind:"fixed",value:0}],[fm],{...settings,account}).rules;
  for(const rto of [false,true])for(const coloaderPickup of [false,true])for(const kg of [20,50,150]){
    const out=calculatePssRate({...rate,account,actualWeightKg:kg,chargeRules:rules,rto,coloaderPickup});
    assert.deepEqual(out.lines.filter(l=>l.code==="fm").map(l=>l.amount),rto?[]:[Math.max(kg,50)]);
  }
  assert.equal(resolveClientChargeOverrides(base,[fm],{...settings,account:"OTHER"}).rules.some(r=>r.code==="fm"),false);
});
