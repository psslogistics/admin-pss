import assert from "node:assert/strict";
import test from "node:test";
import { emailReportRecipient } from "../../lib/employee-workspace-state.ts";

test("email is the only valid proposed report delivery channel",()=>{
 assert.equal(emailReportRecipient("email"," qa@example.test "),"qa@example.test");
 for (const channel of ["sms","whatsapp","download","Email",null,undefined]) assert.equal(emailReportRecipient(channel,"qa@example.test"),null);
 for (const invalid of ["","bad","a@b","one@example.test,two@example.test","one@example.test;two@example.test","x@example.test\nBCC: other@example.test","a".repeat(250)+"@example.test",null]) assert.equal(emailReportRecipient("email",invalid),null);
});
