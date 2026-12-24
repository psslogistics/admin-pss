import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = async relative => readFile(new URL(`../../${relative}`,import.meta.url),"utf8");
const [clear, legacy, status, reset, redirect, rates, actor, callback, proof]=await Promise.all([
 read("app/api/auth/clear-recovery/route.ts"),read("app/api/auth/complete-password-change/route.ts"),read("app/api/auth/recovery-status/route.ts"),read("app/api/auth/reset-password/route.ts"),read("app/api/auth/workspace-redirect/route.ts"),read("app/api/rate-cards/route.ts"),read("lib/auth/recovery-actor.ts"),read("app/auth/callback/route.ts"),read("lib/auth/recovery-marker.ts")
]);
const checks=[
 ["clear-recovery expires only scoped marker",/RECOVERY_COOKIE, '', recoveryCookieOptions\(0\)/.test(clear)],
 ["legacy completion verifies actual actor and refuses standalone flag clearing",/getRecoveryActor\(\)/.test(legacy)&&/must_change_password !== false/.test(legacy)&&!/\.rpc\(|\.update\(/.test(legacy)],
 ["recovery status uses verified actor and signed context proof",/getRecoveryActor\(\)/.test(status)&&/validRecoveryProof/.test(status)&&/issueRecoveryProof/.test(status)],
 ["reset uses verified actor, signed context proof and exact Worker success",/getRecoveryActor\(\)/.test(reset)&&/validRecoveryProof/.test(reset)&&/expected_user_id:actor.userId/.test(reset)&&/expected_session_id:actor.sessionId/.test(reset)&&/result.user_id!==actor.userId/.test(reset)&&!/\.rpc\("complete_password_change"\)/.test(reset)],
 ["getRecoveryActor validates current token with Auth, claims and exact active profile",/getUser\(accessToken\)/.test(actor)&&/getClaims\(accessToken\)/.test(actor)&&/claims\?\.claims\?\.sub !== user.id/.test(actor)&&/status:401/.test(actor)&&/get_auth_context/.test(actor)],
 ["recovery callback requires PKCE recovery exchange and verified session",/sb_flow_id/.test(callback)&&/redirectType !== 'recovery'/.test(callback)&&/getClaims\(data.session.access_token\)/.test(callback)&&/issueRecoveryProof/.test(callback)],
 ["signed marker is HttpOnly Secure host-only root path",/createHmac/.test(proof)&&/timingSafeEqual/.test(proof)&&/httpOnly: true, secure: true/.test(proof)&&/path: "\/"/.test(proof)&&!/domain:/.test(proof)],
 ["legacy workspace redirect is fixed null (no cross-host session)",/redirect_to: null/.test(redirect)],
 ["rate-cards has claims and employee permission gates",/getClaims\(\)[\s\S]*requireEmployeeAccess[\s\S]*has_permission/.test(rates)]
];
for(const [label,ok] of checks)console.log(`${ok?"PASS":"FAIL"}: ${label}`);
assert.ok(checks.every(([,ok])=>ok),"Admin API auth inventory failed");
console.log(`Admin API auth inventory passed (${checks.length} checks).`);
