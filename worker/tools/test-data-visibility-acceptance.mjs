import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const source = fs.readFileSync(path.join(process.cwd(), "worker", "src", "index.ts"), "utf8");
const migration = fs.readFileSync(path.join(process.cwd(), "worker", "migrations", "20261029_client_test_classification.sql"), "utf8");
const pickupMigration = fs.readFileSync(path.join(process.cwd(), "worker", "migrations", "20261029_pickup_test_classification.sql"), "utf8");

const checks = [
  ["client/API identities hide classified records", /function hidesClientTestData\(auth: Auth\)[\s\S]*auth\.kind === "api"[\s\S]*auth\.audience === "client"/],
  ["internal roles retain classified records", /auth\.roles\.has\("client"\) && !hasRole\(auth, \["employee", "admin", "super_admin"\]\)/],
  ["shipment rows use the visibility predicate", /const shipmentVisibility = testDataVisibilityClause\(auth, "s"\)[\s\S]*const clientWhere = \[[\s\S]*shipmentVisibility/],
  ["shipment status counts use the visibility predicate", /const shipmentVisibilityNoAlias = testDataVisibilityClause\(auth\)[\s\S]*const statusRows =/],
  ["shipment tab and delayed counts use an aggregated status read", /statusAggregateSql = `SELECT status, COUNT\(\*\) AS count,[\s\S]*GROUP BY status[\s\S]*counts\.delayed = statusRows\.results\.reduce/],
  ["tracking aggregate indexes cover status, EDD, test visibility, and client scope", /idx_shipments_test_status_edd_created[\s\S]*ON shipments\(is_test, status, edd, created_at DESC\)[\s\S]*idx_shipments_client_test_status_edd_created[\s\S]*ON shipments\(client_id, is_test, status, edd, created_at DESC\)/],
  ["shipment list shared predicate includes test visibility", /const systemWhere = \[statusPredicate, searchFilter, registerClientPredicate, shipmentVisibility\]\.filter\(Boolean\)\.join\(" AND "\)/],
  ["shipment pagination totals use the same shared predicate", /const totalWhere = systemWhere;/],
  ["shipment pagination totals preserve scoped client filter", /SELECT COUNT\(\*\) AS count FROM shipments s WHERE s\.client_id IN \(\$\{[\s\S]*?totalWhere[\s\S]*?\.bind\(\.\.\.auth\.clientIds, \.\.\.filterBinds\)/],
  ["status-count cache separates client and internal views", /hidesClientTestData\(auth\) \? "client-visible" : "internal"/],
  ["dashboard overview applies related-shipment visibility", /const addOverview = \(key: string, scope: string, sql: string, extra: string, visibilityTable = ""\)/],
  ["dashboard overview wallet excludes classified shipments", /addOverview\("wallet", "wallet\.read",[\s\S]*"wallet_transactions"\)/],
  ["dashboard summary collections apply related-shipment visibility", /const visibility = relatedShipmentVisibilityClause\(auth, table\)/],
  ["reports exclude classified shipments", /const reportShipmentVisibility = testDataVisibilityClause\(auth\)/],
  ["complete reports exclude classified related records", /const sourceAlias = table === "ndr_cases"[\s\S]*const visibilityParts = \[relatedShipmentVisibilityClause\(auth, table, sourceAlias\)\]/],
  ["pickup collections exclude classified standalone pickups", /const pickupVisibility = hidesClientTestData\(auth\)[\s\S]*pickup_requests\.is_test/],
  ["pickup detail reads exclude classified records", /hidesClientTestData\(auth\)[\s\S]*pickup\.is_test[\s\S]*Pickup not found/],
  ["administrators can classify pickups without deleting them", /payload\.is_test !== undefined[\s\S]*Only administrators may classify test pickups[\s\S]*is_test = \?/],
  ["warehouses and saved addresses exclude classified records", /const warehouseVisibility = testDataVisibilityClause\(auth\)[\s\S]*const addressVisibility = testDataVisibilityClause\(auth\)/],
  ["billing excludes classified shipment invoices", /COALESCE\(sh\.is_test, 0\) = 0/],
  ["wallet references are linked back to classified shipments", /table === "wallet_transactions"[\s\S]*walletShipmentIdExpression\(alias\)/],
  ["client wallet reads use a bounded transaction query", /route === "\/wallet" && request\.method === "GET"[\s\S]*wallet_transactions WHERE client_id IN[\s\S]*LIMIT 200/],
  ["client wallet reads remove classified linked shipments", /const data = transactions\.results\.filter[\s\S]*shipmentById\.get\(linked\)\?\.is_test/],
  ["wallet keeps the PSS shipment ID visible when the shipment row is missing", /pssShipmentReference = shipmentId \? `PSS ID \$\{shipmentId\}`[\s\S]*record unavailable/],
  ["support and notification records exclude classified shipments", /support_tickets\.shipment_id[\s\S]*notifications\.shipment_id/],
  ["weight and COD records exclude classified shipments", /COALESCE\(s\.is_test, 0\) = 0[\s\S]*weight_reconciliations/],
  ["direct shipment and artifact reads enforce visibility", /const artifactVisibility = testDataVisibilityClause\(auth, "s"\)[\s\S]*const shipmentGetVisibility = testDataVisibilityClause\(auth\)/],
  ["direct document reads enforce visibility", /const documentVisibility = hidesClientTestData\(auth\)[\s\S]*LEFT JOIN shipments s ON s\.id = d\.shipment_id/],
  ["classification migration is present", /ALTER TABLE shipments ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0/],
  ["warehouse classification migration is present", /ALTER TABLE warehouses ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0/],
  ["saved-address classification migration is present", /ALTER TABLE client_addresses ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0/],
  ["pickup classification migration is present", /ALTER TABLE pickup_requests ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0/],
];

const migrationChecks = new Set([
  "classification migration is present",
  "warehouse classification migration is present",
  "saved-address classification migration is present",
  "pickup classification migration is present",
]);
const trackingMigration = fs.readFileSync(path.join(process.cwd(), "worker", "migrations", "20261031_tracking_aggregate_indexes.sql"), "utf8");
for (const [label, pattern] of checks) assert.match(label === "pickup classification migration is present" ? pickupMigration : migrationChecks.has(label) ? migration : label === "tracking aggregate indexes cover status, EDD, test visibility, and client scope" ? trackingMigration : source, pattern, label);
const shipmentGetRoute = source.slice(source.indexOf('const shipmentGet = route.match'), source.indexOf('if (route === "/pickup-slots"'));
assert.match(shipmentGetRoute, /description, origin, destination, origin_address_json, destination_address_json, consignee, declared_value, total_weight_kg, pieces, dimensions_json/,
  "direct shipment details must include client-owned addresses, invoice value, and dimensions");
assert.doesNotMatch(shipmentGetRoute, /NULL AS origin_address_json|NULL AS destination_address_json|NULL AS consignee|NULL AS declared_value|NULL AS dimensions_json/,
  "direct shipment details must not redact client-owned fields behind shipments.sensitive.read");
console.log(`Test-data visibility contract checks passed (${checks.length + 2} checks).`);
