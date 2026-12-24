import test from "node:test";
import assert from "node:assert/strict";
import { issueRecoveryProof, validRecoveryProof, recoveryCookieOptions, RECOVERY_COOKIE } from "../../lib/auth/recovery-marker.ts";

test("recovery proof is session, verified actor, purpose and expiry bound",()=>{
 const now=1700000000000, secret="synthetic-only-test-secret", actor={userId:"fixture-a",sessionId:"fixture-session"};
 const proof=issueRecoveryProof(secret,actor,"recovery-cookie",now);
 assert.equal(validRecoveryProof(secret,proof,actor,"recovery-cookie",now),true);
 assert.equal(validRecoveryProof(secret,proof,actor,"recovery-cookie",now+599000),true);
 assert.equal(validRecoveryProof(secret,proof,actor,"recovery-cookie",now+600000),false);
 assert.equal(validRecoveryProof(secret,proof,{...actor,userId:"fixture-b"},"recovery-cookie",now),false);
 assert.equal(validRecoveryProof(secret,proof,{...actor,sessionId:"other-session"},"recovery-cookie",now),false);
 assert.equal(validRecoveryProof(secret,proof,actor,"required-submit",now),false);
 assert.equal(validRecoveryProof("different-secret",proof,actor,"recovery-cookie",now),false);
 assert.equal(validRecoveryProof(secret,proof.slice(0,-1)+(proof.endsWith("a")?"b":"a"),actor,"recovery-cookie",now),false);
 assert.equal(validRecoveryProof(secret,"1",actor,"recovery-cookie",now),false);
 assert.equal(issueRecoveryProof(undefined,actor,"recovery-cookie",now),null);
 assert.equal(RECOVERY_COOKIE,"__Host-pss-employee-recovery");
 assert.deepEqual(recoveryCookieOptions(),{httpOnly:true,secure:true,sameSite:"lax",path:"/",maxAge:600});
});
