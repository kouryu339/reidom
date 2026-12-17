// Windows release helper. The input is a clean, flat portable distribution.
import { generateKeyPairSync, createPrivateKey, createPublicKey, createHash, sign } from "node:crypto";
import { cpSync, lstatSync, existsSync, mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync, createReadStream } from "node:fs";
import { dirname, resolve, relative, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const [action, keyFile, edition, version, source, dest] = process.argv.slice(2);
const outside = (dir, file) => {
  const rel = relative(realpathSync(dir), file);
  return isAbsolute(rel) || rel.startsWith(".." + sep);
};
const repo = fileURLToPath(new URL("../", import.meta.url));
const raw = key => Buffer.from(key.export({format:"jwk"}).x,"base64url").toString("hex");
assert(keyFile, "Specify a key path outside the repo");
if (action === "keygen") {
  assert(outside(repo, realpathSync(dirname(resolve(keyFile)))), "Keep keys outside the repo");
  const pair = generateKeyPairSync("ed25519");
  writeFileSync(keyFile, pair.privateKey.export({type:"pkcs8",format:"pem"}), {flag:"wx",mode:0o600});
  console.log(raw(pair.publicKey));
} else if (action === "pack") {
  assert(["Desktop","CLI"].includes(edition) && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), "Expected Desktop|CLI and stable X.Y.Z");
  assert(outside(repo,realpathSync(keyFile)) && outside(source,realpathSync(keyFile)), "Unsafe private key location");
  assert(outside(source,realpathSync(dest)), "Output must be outside source");
  const key = createPrivateKey(readFileSync(keyFile));
  assert(key.asymmetricKeyType === "ed25519" && raw(createPublicKey(key)) === process.env.REIDOM_UPDATE_PUBLIC_KEY, "Wrong release key");
  const desktop = edition === "Desktop";
  const launcher = desktop ? "Start-Reidom.cmd" : "reidom.cmd";
  const binary = desktop ? "reidom-console.exe" : "bin/reidom.exe";
  const required = desktop ? ["reidom-engine.exe","reidom-midi-tools.exe","orbit/orbit-runtime.lock.json"] : ["bin/reidom-engine.exe","bin/reidom-midi-tools.exe","bin/DirectML.dll","web/index.html"];
  for (const name of [launcher,binary,...required]) assert(existsSync(join(source,name)), "Missing " + name);
  assert(readFileSync(join(source,binary)).includes(process.env.REIDOM_UPDATE_PUBLIC_KEY), "Rebuild with the public key before packaging");
  const root = "Reidom-" + edition;
  const name = root + "-" + version + "-windows-x64.zip";
  const zip = resolve(dest,name);
  assert(!existsSync(zip) && !existsSync(zip+".sig"), "Refusing to overwrite release");
  const temp = mkdtempSync(join(resolve(dest),".release-"));
  try {
    cpSync(source,join(temp,root,"versions",version),{recursive:true,filter:(file)=>{
      assert(!lstatSync(file).isSymbolicLink(), "Unexpected link in distribution");
      return true;
    }});
    cpSync(join(repo,"engine/assets/starter/ASSETS.md"),
      join(temp,root,"versions",version,"licenses/ASSETS.md"));
    if (desktop) {
      const folder = join(temp,root,"versions",version);
      // Keep the staged, pinned bootstrap for explicit installation and DLL verification only.
      const bootstrap = readFileSync(join(folder,launcher),"utf8").replace(
        /start "" "reidom-console\.exe"\r?\npopd/i,
        'popd\r\nstart "" "%~dp0reidom-console.exe" %*'
      );
      writeFileSync(join(folder,"Install-Orbit.cmd"),bootstrap,{flag:"wx"});
      writeFileSync(join(folder,launcher),[
        "@echo off",
        'if /i "%~1"=="--install-orbit" goto orbit',
        'if exist "%~dp0orbit\\agent_runtime.dll" goto orbit',
        'start "" "%~dp0reidom-console.exe" %*',
        "exit /b %errorlevel%",
        ":orbit",
        '"%~dp0Install-Orbit.cmd" %*',
        ""
      ].join("\r\n"));
      writeFileSync(join(folder,"README.txt"),[
        "Reidom Studio | Windows x64 | Requires WebView2",
        'Start-Reidom.cmd "D:\\Music\\song.mid" --name "My song"',
        'Start-Reidom.cmd "D:\\Music\\song.reidom" (imports a library copy)',
        'Start-Reidom.cmd --project-id ID (opens an existing library project)',
        "Extract the whole ZIP. Run Start-Reidom.cmd from the top folder.",
        "Editing, playback and external MCP agents do not need Orbit.",
        "Optional built-in assistant: close Reidom and run Start-Reidom.cmd --install-orbit.",
        "Requires Windows PowerShell and tar.exe. The installer verifies the archive and DLL.",
        "For offline installation place the pinned ZIP in this version's orbit folder first.",
        "See orbit/orbit-runtime.lock.json for version and SHA-256 checksums.",
        ""
      ].join("\r\n"));
    }
    writeFileSync(join(temp,root,launcher),'@rem previous=\r\n@"%~dp0versions\\'+version+'\\'+launcher+'" %*\r\n');
    execFileSync("tar.exe",["-acf",zip,"-C",temp,root]);
    const hash=createHash("sha256");
    for await (const chunk of createReadStream(zip)) hash.update(chunk);
    const message=Buffer.from(name+"\n"+hash.digest("hex")+"\n");
    writeFileSync(zip+".sig",sign(null,message,key),{flag:"wx"});
    console.log(zip);
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
} else throw new Error("Expected keygen or pack");
