import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fingerprint, releaseGuard, releasePaths } from "./ops-release-guard.mjs";
import { smoke } from "./ops-release-smoke.mjs";

const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40), d = "d".repeat(40), e = "e".repeat(40);
const repository = "synthetic-owner/synthetic-repo";
const token = "synthetic-test-token";
const response = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
function tree(sha, { changed = false, truncated = false, missing = false } = {}) {
  return { sha, truncated, tree: releasePaths.filter(path => !missing || path !== "package.json").map(path => ({ path, type: path === "worker" ? "tree" : "blob", sha: path === "worker" && changed ? e : c })) };
}
function github({ head = a, changed = false, truncated = false, missing = false, moveAfterComparison = false } = {}) {
  let refs = 0;
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    const path = url.replace(`https://api.github.com/repos/${repository}/`, "");
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    calls.push(path);
    if (path === "git/ref/heads/master") {
      refs++;
      return response({ ref: "refs/heads/master", object: { type: "commit", sha: moveAfterComparison && refs > 1 ? e : head } });
    }
    if (path === `git/commits/${a}`) return response({ sha: a, tree: { sha: c } });
    if (path === `git/commits/${b}`) return response({ sha: b, tree: { sha: d } });
    if (path === `git/trees/${c}?recursive=1`) return response(tree(c));
    if (path === `git/trees/${d}?recursive=1`) return response(tree(d, { changed, truncated, missing }));
    throw new Error("Unexpected network call");
  }};
}
const call = fixture => releaseGuard({ repository, releaseSha: a, token, fetchImpl: fixture.fetchImpl });

test("exact current head one read", async () => {
  const mock = github();
  assert.deepEqual(await call(mock), { eligible: true, reason: "exact_head" });
  assert.equal(mock.calls.length, 1);
});
test("newer head with equivalent Worker tree allows deploy and rechecks master", async () => {
  const mock = github({ head: b });
  assert.deepEqual(await call(mock), { eligible: true, reason: "equivalent_worker_paths" });
  assert.equal(mock.calls.filter(x => x === "git/ref/heads/master").length, 2);
});
test("superseded Worker tree cannot deploy", async () => {
  assert.deepEqual(await call(github({ head: b, changed: true })), { eligible: false, reason: "superseded_worker_paths" });
});
test("truncated or missing trees denied", async () => {
  await assert.rejects(call(github({ head: b, truncated: true })), /incomplete/);
  await assert.rejects(call(github({ head: b, missing: true })), /incomplete/);
});
test("master changes during comparison denied", async () => {
  await assert.rejects(call(github({ head: b, moveAfterComparison: true })), /Master changed/);
});
test("API failures denied, no secret printed by helper", async () => {
  await assert.rejects(releaseGuard({ repository, releaseSha: a, token, fetchImpl: async () => new Response("forbidden", { status: 403 }) }), /read failed/);
  await assert.rejects(releaseGuard({ repository: "../unsafe/repo", releaseSha: a, token, fetchImpl: async () => assert.fail("no network") }), /requires/);
});
test("duplicate, wrong object type or invalid hash denied", () => {
  const t = tree(c);
  assert.throws(() => fingerprint({ ...t, tree: [...t.tree, t.tree[0]] }), /incomplete/);
  assert.throws(() => fingerprint({ ...t, tree: t.tree.map(entry => ({ ...entry, sha: "invalid" })) }), /incomplete/);
  assert.throws(() => fingerprint({ ...t, tree: t.tree.map(entry => ({ ...entry, type: "commit" })) }), /incomplete/);
});
function smokeMock({ healthStatus = 200, environment = "production", anonymous = 401, contentType = "application/json" } = {}) {
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(!("Authorization" in options.headers));
    if (url === "https://synthetic.invalid/health") return new Response(JSON.stringify({ ok: true, environment }), {status: healthStatus, headers: {"Content-Type":contentType}});
    if (url === "https://synthetic.invalid/v1/me") return new Response("", {status: anonymous});
    throw new Error("unexpected smoke URL");
  }};
}
test("production health and anonymous denial use two bounded unauthenticated GETs", async () => {
  const mock = smokeMock();
  await smoke({base:"https://synthetic.invalid", fetchImpl:mock.fetchImpl});
  assert.equal(mock.calls.length, 2);
});
test("wrong environment, false content type and HTTP failures fail closed before account read", async () => {
  for (const input of [{environment:"staging"}, {contentType:"text/html"}, {healthStatus:503}]) {
    const mock = smokeMock(input);
    await assert.rejects(smoke({base:"https://synthetic.invalid", fetchImpl:mock.fetchImpl}));
    assert.equal(mock.calls.length, 1);
  }
});
test("anonymous account exposure fails smoke", async () => {
  await assert.rejects(smoke({base:"https://synthetic.invalid", fetchImpl:smokeMock({anonymous:200}).fetchImpl}), /not denied/);
});
test("workflow serializes and guards each production mutation, checks weight regression, and runs smoke", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-worker.yml", import.meta.url), "utf8");
  assert.match(workflow, /concurrency:\s*\n\s*group: pss-worker-production\s*\n\s*cancel-in-progress: false/);
  assert.match(workflow, /weight-reconciliation-window\.test\.mjs/);
  for (const [id, label] of [["guard_repair","Repair known"],["guard_migrate","Apply D1 migrations"],["guard_deploy","Deploy pss-api"]]) {
    assert.ok(workflow.indexOf(`id: ${id}`) < workflow.indexOf(`name: ${label}`));
    assert.ok(workflow.includes(`steps.${id}.outputs.eligible == 'true'`));
  }
  assert.match(workflow, /node pilot\/ops-release-smoke\.mjs/);
  assert.match(workflow, /ops-release-guard\.mjs --after-remote-step/);
});
