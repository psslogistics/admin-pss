import assert from "node:assert/strict";
import { calculatePssRate, standardB2BRiskCharges, usesStandardB2BFreightFloor } from "../src/pricing-engine.ts";

const base = {
  actualWeightKg: 10,
  invoiceValue: 1000,
  chargeRules: [],
  gstPercent: 0,
};

const account04 = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
});
assert.equal(account04.originZone, "N1");
assert.equal(account04.destinationZone, "S1");
assert.equal(account04.chargeableWeightKg, 20);
assert.equal(account04.lines[0].amount, 364);

const account08 = calculatePssRate({
  ...base,
  account: "08",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
});
assert.equal(account08.lines[0].amount, 178);
assert.notEqual(account04.lines[0].amount, account08.lines[0].amount);

const namoOther = calculatePssRate({
  ...base,
  account: "other",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
});
assert.equal(namoOther.originZone, "N1");
assert.equal(namoOther.destinationZone, "S1");
assert.equal(namoOther.lines[0].amount, 304);

const nonMetroState = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Mysuru",
  originState: "Karnataka",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
});
assert.equal(nonMetroState.originZone, "S1");
assert.equal(nonMetroState.destinationZone, "S1");

const volumetric = calculatePssRate({
  ...base,
  account: "04",
  actualWeightKg: 25,
  volumetricWeightKg: 50,
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
});
assert.equal(volumetric.chargeableWeightKg, 50);
assert.equal(volumetric.lines[0].amount, 910);

const rto = calculatePssRate({
  ...base,
  account: "04",
  actualWeightKg: 10,
  rto: true,
  forwardOriginZoneOverride: "N1",
  forwardDestinationZoneOverride: "S1",
  forwardRatePerKg: 18.2,
  originCity: "Bengaluru",
  originState: "Karnataka",
  destinationCity: "Delhi",
  destinationState: "Delhi",
});
assert.equal(rto.lines[0].amount, 364);

const extras = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
  oda: true,
  chargeRules: [
    { code: "docket", label: "LR charge", kind: "fixed", value: 50, displayOrder: 1 },
    { code: "fov", label: "FOV", kind: "percent", basis: "invoice_value", value: 5, minimum: 80, displayOrder: 2 },
    { code: "oda", label: "ODA surcharge", kind: "per_kg", value: 3, minimum: 750, condition: "oda_or_opa", marker: "*", displayOrder: 3 },
    { code: "green_tax", label: "Green tax", kind: "fixed", value: 999, enabled: false, displayOrder: 4 },
  ],
});
assert.equal(extras.lines.find((line) => line.code === "fov")?.amount, 80);
assert.equal(extras.lines.find((line) => line.code === "oda")?.marker, "*");
assert.equal(extras.oda, true);
assert.equal(extras.opa, false);
assert.equal(extras.lines.find((line) => line.code === "green_tax"), undefined);
assert.equal(extras.lines.find((line) => line.code === "oda")?.amount, 750);
assert.equal(extras.total, 1244);

const odaPerKg = calculatePssRate({
  ...base,
  account: "04",
  actualWeightKg: 300,
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
  oda: true,
  chargeRules: [{ code: "oda", label: "ODA surcharge", kind: "per_kg", value: 3, minimum: 750, condition: "oda_or_opa", marker: "*" }],
});
assert.equal(odaPerKg.lines.find((line) => line.code === "oda")?.amount, 900);

const capped = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
  chargeRules: [
    { code: "fuel", label: "Fuel surcharge", kind: "percent", basis: "freight", value: 10, maximum: 25, displayOrder: 1 },
  ],
});
assert.equal(capped.lines.find((line) => line.code === "fuel")?.amount, 25);

const gst = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Bengaluru",
  destinationState: "Karnataka",
  gstPercent: 18,
});
assert.equal(gst.subtotal, 364);
assert.equal(gst.gst, 65.52);
assert.equal(gst.total, 429.52);

const standardRules = [
  { code: "docket", label: "Docket", kind: "fixed", value: 50, displayOrder: 10 },
  { code: "fuel", label: "Fuel", kind: "percent", basis: "freight", value: 10, displayOrder: 20 },
  { code: "oda", label: "ODA", kind: "per_kg", value: 3, minimum: 750, condition: "oda_or_opa", displayOrder: 40 },
  { code: "minimum_freight", label: "Legacy minimum", kind: "minimum", value: 500, basis: "subtotal", displayOrder: 60 },
];
const standard = { account: "other", originZoneOverride: "N1", destinationZoneOverride: "N3", rateMatrix: { "N1->N3": 6.5 }, chargeRules: standardRules, useStandardFreightFloor: true, gstPercent: 18 };
const atTwenty = calculatePssRate({ ...standard, actualWeightKg: 20 });
assert.equal(atTwenty.chargeableWeightKg, 20);
assert.equal(atTwenty.lines.find(l => l.code === "minimum_freight")?.amount, 157);
assert.equal(atTwenty.subtotal, 350);
assert.equal(calculatePssRate({ ...standard, actualWeightKg: 17 }).subtotal, atTwenty.subtotal);
const justAboveTwenty = calculatePssRate({ ...standard, actualWeightKg: 20.01 });
assert.equal(justAboveTwenty.lines.find(l => l.code === "minimum_freight")?.amount, 156.92);
assert.equal(justAboveTwenty.subtotal, 350);
const customThresholdAt = calculatePssRate({ ...standard, minimumWeightKg: 25, actualWeightKg: 25 });
assert.equal(customThresholdAt.lines.find(l => l.code === "minimum_freight")?.amount, 121.25);
const customThresholdAbove = calculatePssRate({ ...standard, minimumWeightKg: 25, actualWeightKg: 25.01 });
assert.equal(customThresholdAbove.lines.find(l => l.code === "minimum_freight")?.amount, 121.17);
const quote = calculatePssRate({ ...standard, actualWeightKg: 10, volumetricWeightKg: 36, oda: true, invoiceValue: 1000, riskCharges: standardB2BRiskCharges(true) });
assert.equal(quote.chargeableWeightKg, 36);
assert.deepEqual(quote.lines.map(l => [l.code, l.amount]), [["freight",234],["docket",50],["fuel",23.4],["minimum_freight",42.6],["oda",750],["carrier_risk",80],["gst",212.4]]);
assert.equal(quote.subtotal,1180);
assert.equal(quote.total,1392.4);
assert.equal(calculatePssRate({ ...standard, actualWeightKg: 40 }).lines.find(l => l.code === "minimum_freight")?.amount, 14);
assert.equal(calculatePssRate({ ...standard, actualWeightKg: 50 }).lines.find(l => l.code === "minimum_freight"), undefined);
for (const basis of ["freight_plus_docket", "subtotal"]) {
  const fuelBeforeFloor = standardRules.map(rule => rule.code === "fuel" ? { ...rule, basis } : rule);
  const sample = calculatePssRate({
    ...standard,
    actualWeightKg: 231.6 / 6.5,
    rateMatrix: { "N1->N1": 6.5 },
    originZoneOverride: "N1",
    destinationZoneOverride: "N1",
    chargeRules: fuelBeforeFloor,
  });
  assert.equal(sample.lines.find(line => line.code === "freight")?.amount, 231.6);
  assert.equal(sample.lines.find(line => line.code === "docket")?.amount, 50);
  assert.equal(sample.lines.find(line => line.code === "fuel")?.amount, 28.16);
  assert.equal(sample.lines.find(line => line.code === "minimum_freight")?.amount, 40.24);
}
for (const [freight, expected] of [[272.72, 0.01], [272.73, 0], [272.74, 0]]) {
  const result = calculatePssRate({ ...standard, actualWeightKg: 20, rateMatrix: { "N1->N3": freight / 20 } });
  assert.equal(result.lines.find(l => l.code === "minimum_freight")?.amount ?? 0, expected);
  assert.equal(result.subtotal, freight === 272.74 ? 350.01 : 350);
}
const cappedFuelFloor = calculatePssRate({ ...standard, actualWeightKg: 20, chargeRules: standardRules.map(r => r.code === "fuel" ? { ...r, maximum: 5 } : r) });
assert.equal(cappedFuelFloor.lines.find(l => l.code === "fuel").amount, 5);
assert.equal(cappedFuelFloor.lines.find(l => l.code === "minimum_freight").amount, 165);
const disabledFuelFloor = calculatePssRate({ ...standard, actualWeightKg: 20, chargeRules: standardRules.map(r => r.code === "fuel" ? { ...r, enabled: false } : r) });
assert.equal(disabledFuelFloor.lines.find(l => l.code === "fuel"), undefined);
assert.equal(disabledFuelFloor.lines.find(l => l.code === "minimum_freight").amount, 170);
const historical = calculatePssRate({ ...standard, actualWeightKg: 20, legacyStandardFreightFloor: true });
assert.equal(historical.subtotal, 363);
assert.equal(historical.standard_freight_floor_includes_fuel, undefined);
assert.equal(quote.standard_freight_floor_includes_fuel, true);
const specialRules = standardRules.map(r => r.code === "minimum_freight" ? { ...r, value: 450 } : r);
assert.equal(usesStandardB2BFreightFloor(specialRules),false);
assert.equal(calculatePssRate({ ...standard, chargeRules:specialRules, actualWeightKg: 20 }).subtotal,450);
assert.equal(calculatePssRate({ ...standard, actualWeightKg: 36, rto:true }).lines.find(l => l.code === "minimum_freight"),undefined);
const conditionalRules = [
  ...standardRules.filter(rule => rule.code !== "oda"),
  {code:"oda",label:"Destination ODA",kind:"per_kg",basis:"chargeable_weight",value:3,minimum:750,condition:"oda_destination_only"},
  {code:"to_pay_fee",label:"To Pay",kind:"fixed",value:100,condition:"to_pay_only"},
  {code:"cod_fee",label:"COD",kind:"fixed",value:80,condition:"cod_only"},
  {code:"csd_army_mall",label:"Legacy combined",kind:"fixed",value:700,condition:"csd_army_mall"},
  {code:"csd_army_delivery",label:"CSD",kind:"fixed",value:750,condition:"csd_army_only"},
  {code:"mall_delivery",label:"Mall not billed",kind:"fixed",value:0,condition:"mall_only",enabled:false},
];
const conditionQuote = input => Object.fromEntries(calculatePssRate({ ...standard, actualWeightKg:20, chargeRules:conditionalRules, ...input }).lines.map(l=>[l.code,l.amount]));
assert.equal(conditionQuote({oda:true,pickupOda:true}).oda,undefined);
assert.equal(conditionQuote({oda:true,destinationOda:true}).oda,750);
assert.equal(conditionQuote({toPayOnly:true,codOrToPay:true}).to_pay_fee,100);
assert.equal(conditionQuote({toPayOnly:true,codOrToPay:true}).cod_fee,undefined);
assert.equal(conditionQuote({codOnly:true,codOrToPay:true}).cod_fee,80);
assert.equal(conditionQuote({codOnly:true,codOrToPay:true}).to_pay_fee,undefined);
assert.equal(conditionQuote({deliveryService:"csd_army",csdArmyMall:true}).csd_army_delivery,750);
assert.equal(conditionQuote({deliveryService:"csd_army",csdArmyMall:true}).csd_army_mall,undefined);
assert.equal(conditionQuote({deliveryService:"mall",csdArmyMall:true}).csd_army_mall,undefined);
assert.equal(conditionQuote({deliveryService:"mall",csdArmyMall:true}).mall_delivery,undefined);
assert.equal(conditionQuote({csdArmyMall:true}).csd_army_mall,700);

const halfPaise = calculatePssRate({
  ...base,
  account: "04",
  originCity: "Delhi",
  originState: "Delhi",
  destinationCity: "Delhi",
  destinationState: "Delhi",
  rateMatrix: { "N1->N1": 2.015 },
  gstPercent: 18,
  chargeRules: [{ code: "fuel", label: "Fuel", kind: "percent", basis: "freight", value: 25 }],
});
assert.equal(halfPaise.lines.find(line => line.code === "freight")?.amount, 40.30);
assert.equal(halfPaise.lines.find(line => line.code === "fuel")?.amount, 10.08, "₹10.075 must round half-up to ₹10.08");
assert.equal(halfPaise.subtotal, 50.38);
assert.equal(halfPaise.total, 59.45);

console.log("Delhivery B2B pricing engine acceptance scenarios passed.");
