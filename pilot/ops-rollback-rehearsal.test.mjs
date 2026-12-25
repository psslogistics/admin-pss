import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { rehearseRollback } from "./ops-rollback-rehearsal.mjs";
function git(repo,args) {
  return execFileSync("git",["-C",repo,...args],{encoding:"utf8",windowsHide:true}).trim();
}
function fixture(fn) {
  const root=realpathSync(tmpdir());
  const path=mkdtempSync(join(root,"pss-rollback-fixture-"));
  try {
    git(path,["init","--quiet"]);
    git(path,["config","user.email","synthetic@example.invalid"]);
    git(path,["config","user.name","Synthetic QA"]);
    git(path,["config","core.autocrlf","false"]);
    writeFileSync(join(path,"text.txt"),"one\n");
    writeFileSync(join(path,"blob.bin"),Buffer.from([0,1,2,3,255]));
    git(path,["add","."]);git(path,["commit","--quiet","-m","initial"]);
    const previous=git(path,["rev-parse","HEAD"]);
    writeFileSync(join(path,"blob.bin"),Buffer.from([0,3,2,1,254]));
    rmSync(join(path,"text.txt"));
    mkdirSync(join(path,"migrations"));
    writeFileSync(join(path,"migrations","demo.sql"),"-- synthetic only");
    git(path,["add","-A"]);git(path,["commit","--quiet","-m","changed"]);
    const current=git(path,["rev-parse","HEAD"]);
    // Worktree is dirty deliberately; rehearsals must not touch it.
    writeFileSync(join(path,"uncommitted.txt"),"preserve this file");
    return fn(path,previous,current);
  } finally {
    const target=realpathSync(path), rel=relative(root,target);
    if(!rel.startsWith("pss-rollback-fixture-") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) throw new Error("Unsafe fixture cleanup");
    rmSync(target,{recursive:true,force:true});
  }
}
test("reverses text deletion, binary change and migration addition in isolated Git index",()=>{
  fixture((repo,previous,current)=>{
    const before=git(repo,["status","--porcelain"]);
    const r=rehearseRollback(repo,previous,current);
    assert.equal(r.expected_tree,git(repo,["rev-parse",`${previous}^{tree}`]));
    assert.equal(r.restored_tree,r.expected_tree);
    assert.equal(r.source_rollback_verified,true);
    assert.equal(r.migration_paths_changed,true);
    assert.equal(r.restores_database_or_private_documents,false);
    assert.equal(r.live_rollback_authorized,false);
    assert.equal(git(repo,["status","--porcelain"]),before);
    assert.equal(git(repo,["rev-parse","HEAD"]),current);
  });
});
test("rejects reversed ancestry, same commit and abbreviated SHA",()=>{
  fixture((repo,previous,current)=>{
    assert.throws(()=>rehearseRollback(repo,current,previous));
    assert.throws(()=>rehearseRollback(repo,previous,previous));
    assert.throws(()=>rehearseRollback(repo,previous.slice(0,7),current));
  });
});
