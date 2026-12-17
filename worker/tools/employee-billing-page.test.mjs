import assert from "node:assert/strict";
import { test } from "node:test";
import { validateEmployeeBillingPage, formatEmployeeBillingAmount, isEmployeeBillingPageOutOfRange } from "../../lib/employee-billing-page.ts";

const page = { data: [{ id: "invoice" }], pagination: { offset: 50, total: 65, next_offset: 51, has_more: true } };
test("existing Worker can supply unfiltered pages but cannot silently ignore new filters", () => {
  assert.equal(validateEmployeeBillingPage(page, 50, false), page);
  assert.throws(() => validateEmployeeBillingPage(page, 50, true), /did not apply/);
  const current = { ...page, applied_billing_filters: true };
  assert.equal(validateEmployeeBillingPage(current, 50, true), current);
});
test("wrong or inconsistent pages are not displayed", () => {
  assert.throws(() => validateEmployeeBillingPage(page, 0, false), /valid billing page/);
  assert.throws(() => validateEmployeeBillingPage({ ...page, pagination: { ...page.pagination, next_offset: 50 } }, 50, false), /valid billing page/);
  assert.throws(() => validateEmployeeBillingPage({ ...page, pagination: null }, 50, false), /valid billing page/);
  assert.doesNotThrow(() => validateEmployeeBillingPage({ data: [], pagination: { offset: 50, total: 49, next_offset: 50, has_more: false } }, 50, false));
});
test("a pending amount isn't posted as zero; a true zero is still displayed", () => {
  for (const value of [null, undefined, "   ", NaN, "pending"]) assert.equal(formatEmployeeBillingAmount(value), "Amount pending");
  assert.equal(formatEmployeeBillingAmount(0), "INR 0.00");
  assert.equal(formatEmployeeBillingAmount("1234.5"), "INR 1,234.50");
});

test("an empty page after records shrink still distinguishes remaining matches", () => {
  assert.equal(isEmployeeBillingPageOutOfRange(50, 49, 0), true);
  assert.equal(isEmployeeBillingPageOutOfRange(50, 50, 0), true);
  assert.equal(isEmployeeBillingPageOutOfRange(50, 51, 1), false);
  assert.equal(isEmployeeBillingPageOutOfRange(50, 0, 0), false);
  assert.equal(isEmployeeBillingPageOutOfRange(0, 0, 0), false);
});
