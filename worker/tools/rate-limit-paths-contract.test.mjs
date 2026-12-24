import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import {readFile} from "node:fs/promises";
import {KNOWN_STATIC_RATE_PATHS,KNOWN_DYNAMIC_RATE_PATTERNS,rateBucketForPath,UNKNOWN_AUTHENTICATED_PATH_BUCKET} from "../src/rate-limit-paths.ts";

// The runtime list is intentionally conservative: route shape only, not a
// method/scope authorization decision. Compare with the actual dispatcher AST
// rather than maintain an untested list of guessed paths.
test("rate-path recognition covers every static and dynamic dispatcher shape",async()=>{
 const text=await readFile(new URL("../src/index.ts",import.meta.url),"utf8");
 const source=ts.createSourceFile("index.ts",text,ts.ScriptTarget.Latest,true);let fetch;
 function find(n){if(ts.isVariableDeclaration(n)&&n.name.getText(source)==="worker"&&n.initializer&&ts.isObjectLiteralExpression(n.initializer))fetch=n.initializer.properties.find(p=>ts.isMethodDeclaration(p)&&p.name.getText(source)==="fetch");ts.forEachChild(n,find)}find(source);assert.ok(fetch,"Worker fetch dispatcher shape changed; review recognized routes");
 const paths=new Set(),patterns=new Map(),route=n=>!!n&&ts.isIdentifier(n)&&n.text==="route",str=n=>ts.isStringLiteral(n)?n.text:null,internalUses=[];
 function pattern(n){let regex;if(ts.isRegularExpressionLiteral(n)){const raw=n.getText(source),last=raw.lastIndexOf("/");regex=new RegExp(raw.slice(1,last),raw.slice(last+1))}else if(ts.isNewExpression(n)&&n.expression.getText(source)==="RegExp"&&n.arguments?.length===1&&ts.isStringLiteral(n.arguments[0]))regex=new RegExp(n.arguments[0].text);else assert.fail("Unrecognized route matcher: "+n.getText(source));assert.ok(!/[gy]/.test(regex.flags),"stateful route pattern");patterns.set(regex.source,regex.flags)}
 function walk(n){
  if(ts.isBinaryExpression(n)&&[ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.EqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsToken].includes(n.operatorToken.kind)&&(route(n.left)||route(n.right))){assert.equal(n.operatorToken.kind,ts.SyntaxKind.EqualsEqualsEqualsToken,"New comparison strategy; review path recognition");const value=route(n.left)?str(n.right):str(n.left);assert.notEqual(value,null,"Nonliteral route comparison");paths.add(value)}
  if(ts.isCallExpression(n)){
   const expr=n.expression;
   if(ts.isPropertyAccessExpression(expr)){const target=expr.expression,method=expr.name.text;if(route(target)&&method==="match")pattern(n.arguments[0]);else if(method==="test"&&n.arguments.length===1&&route(n.arguments[0]))pattern(target);else if(route(target)){assert.ok(["endsWith","slice"].includes(method),"Unhandled route method: "+n.getText(source));internalUses.push(n.getText(source))}else if(n.arguments.some(route))assert.fail("Unhandled route passed to member call: "+n.getText(source));}
   else if(n.arguments.some(route))assert.ok(["rateBucketForPath","handleReportEmailSchedules","safeUnexpectedRouteLabel"].includes(expr.getText(source)),"New route delegation; review recognized routes: "+n.getText(source));
  }
  if(ts.isVariableDeclaration(n)&&n.name.getText(source)==="collectionRoutes"){assert.ok(n.initializer&&ts.isObjectLiteralExpression(n.initializer),"collection route map changed");for(const prop of n.initializer.properties){assert.ok(ts.isPropertyAssignment(prop)&&ts.isStringLiteral(prop.name),"computed collection route");paths.add(prop.name.text)}}
  if(ts.isElementAccessExpression(n)&&route(n.argumentExpression))assert.equal(n.expression.getText(source),"collectionRoutes","new dynamic route dispatch");
  if(ts.isSwitchStatement(n)&&route(n.expression))assert.fail("new switch route matcher");
  ts.forEachChild(n,walk);
 }
 walk(fetch);assert.deepEqual([...paths].sort(),[...KNOWN_STATIC_RATE_PATHS]);assert.deepEqual([...patterns].sort(),[...KNOWN_DYNAMIC_RATE_PATTERNS]);
 // These nine uses are within already-matched handlers (scope/tracking or audit
 // presentation), not independent dispatch. A new use requires manual review.
 assert.deepEqual(internalUses.sort(),['route.endsWith("/tracking")','route.endsWith("/tracking")','route.endsWith("/tracking")','route.slice(1)','route.slice(1)','route.slice(1)','route.slice(1)','route.slice(1, -1)','route.slice(1, -1)'].sort());
 for(const path of paths)assert.equal(rateBucketForPath(path),path);
});

test("known route samples retain exact per-resource buckets; genuinely unmatched shapes share a single bucket",()=>{
 const known=['/tickets/a','/api-keys/a','/billing/a/credit-receipt','/departments/a','/documents/a','/fujiyama/shipments/a','/master-records','/master-records/a','/notifications/a','/pickups/a','/pincodes/123456','/pricing/pincode-datasets/a/chunks','/pricing/pincode-datasets/a/publish','/pricing/pincode-datasets/a/source','/pricing/versions/a','/pricing/versions/a/client-charges','/pricing/versions/a/oda-minimum','/pricing/versions/a/publish','/pricing/versions/a/restore-courier','/provider-account-policies/a','/provider-accounts/a','/report-email-schedules/a','/security/sessions/a/revoke','/shipments/a','/shipments/a/tracking','/shipments/a/label','/shipments/a/sticker','/shipments/a/lr-copy','/shipments/a/document','/shipments/a/documents','/shipments/a/provider-corrections','/shipments/a/retry-booking','/tasks/a','/tickets/a/messages','/warehouses/a','/warehouses/a/verify','/weight-reconciliation/a/provider-update','/weight-reconciliation/a/resolve','/weight-reconciliation/a/ticket','/shipments/%2F/tracking'];
 for(const path of known)assert.equal(rateBucketForPath(path),path);
 for(const [pattern,flags] of KNOWN_DYNAMIC_RATE_PATTERNS)assert.ok(known.some(path=>new RegExp(pattern,flags).test(path)),"missing dynamic sample: "+pattern);
 for(const path of ['/nonexistent-1','/nonexistent-2','/pricing/no/such/route','/shipments/a/tracking/extra','/pincodes/not-six','/pincodes/1234567','/','/unknown-authenticated-path-v1'])assert.equal(rateBucketForPath(path),UNKNOWN_AUTHENTICATED_PATH_BUCKET);
});
