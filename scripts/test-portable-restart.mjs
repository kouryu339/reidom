// Run from the repository root after building the Windows desktop release.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const app = resolve("apps/studio-web/src-tauri");
const { version } = JSON.parse(readFileSync(join(app,"tauri.conf.json")));
assert.match(version, /^\d+\.\d+\.\d+$/);
const root = mkdtempSync(resolve("build/restart-test-"));
const old = join(root, "versions", version), next = join(root, "versions", "9.8.7_test");
const exe = join(old,"reidom-console.exe"), marker = join(next,"started.txt");
try {
  mkdirSync(old,{recursive:true});
  mkdirSync(join(next,"orbit"),{recursive:true});
  copyFileSync(join(app,"target/release/reidom-console.exe"),exe);
  for (const file of ["reidom-console.exe","reidom-engine.exe","reidom-midi-tools.exe","orbit/orbit-runtime.lock.json"])
    writeFileSync(join(next,file),"");
  writeFileSync(join(root,"Start-Reidom.cmd"),"@rem previous="+version+"\r\n@\"%~dp0versions\\9.8.7_test\\Start-Reidom.cmd\" %*\r\n");
  writeFileSync(join(next,"Start-Reidom.cmd"),"@echo started>>started.txt\r\n");
  for (const target of ["","9.8.6","9.8.7"]) {
    const child = spawn(exe,["--finish-portable-update"],{cwd:old, windowsHide:true,timeout:10000});
    let error = "";
    child.stderr.on("data", chunk => { error += chunk; });
    const exited = once(child,"close");
    child.stdin.write(target);
    await wait(350);
    assert.equal(child.exitCode,null);
    assert.ok(!existsSync(marker));
    child.stdin.end();
    assert.equal((await exited)[0],0);
    if (target==="9.8.6") assert.match(error,/Update launcher changed/);
    else assert.equal(error,"");
    assert.equal(existsSync(marker),target==="9.8.7");
  }
  assert.equal(readFileSync(marker,"utf8").trim(),"started");
  console.log("PASS: cancelled close, stale target, wait for EOF and start once");
} finally {
  rmSync(root,{recursive:true,maxRetries:5});
}
