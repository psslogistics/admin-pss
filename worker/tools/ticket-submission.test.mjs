import assert from "node:assert/strict";
import { test } from "node:test";
import { createTicketSubmission } from "../../lib/ticket-submission.ts";

test("Employee ticket creation blocks concurrent submits and reuses the retry key", () => {
  let counter = 0;
  const submission = createTicketSubmission(() => String(++counter));
  assert.equal(submission.begin("original"), "1");
  assert.equal(submission.begin("original"), null);
  assert.equal(submission.begin("edited"), null);
  submission.finish("original", false);
  assert.equal(submission.begin("edited"), "2");
  submission.finish("edited", false);
  assert.equal(submission.begin("original"), "1");
  submission.finish("original", true);
  assert.equal(submission.begin("original"), "3");
  submission.finish("original", true);
  assert.equal(submission.begin("edited"), "2");
});
