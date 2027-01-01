import test from "node:test";
import assert from "node:assert/strict";
import { effectiveShipmentWeightKg, originalBookedWeightKg, findProviderWeight } from "../src/provider-weight.ts";

test("reads nested measured and charged weight fields and converts grams", () => {
  assert.deepEqual(findProviderWeight({ data: [{ actual_weight: { value: "18.5", unit: "kg" }, charged_weight: "22000 g" }] }), {
    measuredKg: 18.5,
    chargeableKg: 22,
  });
});

test("reads Delhivery-style dead and billed weight aliases", () => {
  assert.deepEqual(findProviderWeight({ data: [{ dead_weight: "24 kg", billed_weight: { value: 26500, unit: "g" } }] }), {
    measuredKg: 24,
    chargeableKg: 26.5,
  });
});

test("keeps declared and provider weight, and only applies a recorded booked floor", () => {
  assert.equal(effectiveShipmentWeightKg(24, 22), 24);
  assert.equal(effectiveShipmentWeightKg(12, 18, 20), 20);
  assert.equal(effectiveShipmentWeightKg(12, 23.4567), 23.457);
});

test("does not invent a weight from absent or invalid provider fields", () => {
  assert.deepEqual(findProviderWeight({ data: [{ freight: 420 }] }), { measuredKg: null, chargeableKg: null });
  assert.deepEqual(findProviderWeight({ charged_weight: 0 }), { measuredKg: null, chargeableKg: null });
});

test("small unpriced weights and custom booked minimums do not inherit 20kg", () => {
  assert.equal(effectiveShipmentWeightKg(3, 3), 3);
  assert.equal(effectiveShipmentWeightKg(3, 2, 5), 5);
  assert.equal(effectiveShipmentWeightKg(3, 6, 5), 6);
  assert.equal(effectiveShipmentWeightKg(3, 3, 524000 / 2832), 524000 / 2832);
  assert.equal(originalBookedWeightKg(null, '{"chargeableWeightKg":3}'),3);
  assert.equal(originalBookedWeightKg(4,'{"chargeableWeightKg":20}'),4);
  assert.equal(originalBookedWeightKg(null, "{broken"),0);
});

test("explicit units override legacy size guessing and malformed values cannot authorize a debit", () => {
  for (const actual_weight of ["500 g", { value: 500, unit: "g" }, { grams: 500 }, "0.5 kilogram"]) {
    assert.equal(findProviderWeight({ actual_weight }).measuredKg, 0.5);
  }
  assert.equal(findProviderWeight({ billedWeight: "1,200 kg" }).chargeableKg, 1200);
  assert.equal(findProviderWeight({ measuredWeightGrams: 800 }).measuredKg, 0.8);
  for (const billedWeight of ["500 lb", true, "10-20", "12.5 kg extra", {weight: 500, unit: "lb"}]) {
    assert.deepEqual(findProviderWeight({ billedWeight }), {measuredKg:null, chargeableKg:null});
  }
  assert.equal(findProviderWeight({ billedWeightKg: "900 g" }).chargeableKg, null);
});
