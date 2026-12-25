import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SHA = /^[a-f0-9]{40}$/;
const MAX_DIFF = 64 * 1024 * 1024;
function git(args, {input, env = process.env} = {}) {
  // No shell expansion, hooks, network transfer, checkout, remote API or credentials.
  const r = spawnSync("git", ["-c","core.hooksPath=/dev/null",...args], {
    input, env, maxBuffer: MAX_DIFF, windowsHide: true
  });
  if (r.error || r.status !== 0) throw new Error("Local Git rehearsal step failed");
  return r.stdout;
}

export function rehearseRollback(repoPath, previousSha, currentSha) {
  if (!SHA.test(previousSha) || !SHA.test(currentSha) || previousSha === currentSha) throw new Error("Two distinct full commit SHAs are required");
  const repo = realpathSync(repoPath);
  const fromRepo = ["-C",repo];
  const previous = git([...fromRepo,"rev-parse","--verify",`${previousSha}^{commit}`]).toString().trim();
  const current = git([...fromRepo,"rev-parse","--verify",`${currentSha}^{commit}`]).toString().trim();
  if (previous !== previousSha || current !== currentSha) throw new Error("Commit identity mismatch");
  git([...fromRepo,"merge-base","--is-ancestor",previous,current]);

  // Clone only an authorized local Git directory into a disposable directory.
  // Never switch or modify the caller's branch, index or objects.
  const tempRoot = realpathSync(tmpdir());
  const temp = mkdtempSync(join(tempRoot,"pss-source-rollback-"));
  try {
    const bare = join(temp,"source.git");
    git(["clone","--quiet","--bare","--no-hardlinks","--local","--",repo,bare]);
    const local = ["--git-dir",bare];
    const env = {...process.env,GIT_INDEX_FILE:join(temp,"rehearsal.index")};
    const expected = git([...local,"rev-parse",`${previous}^{tree}`],{env}).toString().trim();
    const currentTree = git([...local,"rev-parse",`${current}^{tree}`],{env}).toString().trim();
    if (expected === currentTree) throw new Error("Distinct commits have the same source tree; no rollback is needed");
    git([...local,"read-tree",current],{env});
    const patch = git([...local,"diff","--binary","--full-index","--no-ext-diff","--no-textconv","--no-renames",previous,current],{env});
    git([...local,"apply","--cached","--reverse","--check","-"],{input:patch,env});
    git([...local,"apply","--cached","--reverse","-"],{input:patch,env});
    const actual = git([...local,"write-tree"],{env}).toString().trim();
    if (actual !== expected) throw new Error("Reverse source patch does not restore the previous tree");
    const changedPaths = git([...local,"diff","--name-only","-z",previous,current],{env}).toString().split("\0").filter(Boolean);
    return {
      previous_commit:previous,
      current_commit:current,
      expected_tree:expected,
      restored_tree:actual,
      source_rollback_verified:true,
      migration_paths_changed:changedPaths.some(path=>/(^|\/)migrations\//.test(path)),
      live_rollback_authorized:false,
      restores_database_or_private_documents:false,
    };
  } finally {
    const target = realpathSync(temp);
    const rel = relative(tempRoot,target);
    if (!rel.startsWith("pss-source-rollback-") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
      throw new Error("Unsafe rehearsal cleanup rejected");
    }
    rmSync(target,{recursive:true,force:true});
  }
}
function main() {
  try {
    if (process.argv.length !== 5) throw new Error("Usage: node pilot/ops-rollback-rehearsal.mjs repo previous_sha current_sha");
    console.log(JSON.stringify(rehearseRollback(process.argv[2],process.argv[3],process.argv[4]),null,2));
  } catch {
    console.error("Source rollback rehearsal failed; verify full SHAs, ancestry and writable temporary directory. No production change.");
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
