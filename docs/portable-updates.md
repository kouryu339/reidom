# Signed portable updates (Windows x64)

This is package authentication, not Windows Authenticode. No certificate purchase or update server is required. Users must obtain the first trusted versioned ZIP manually. Flat ZIPs and development builds without a key can only check GitHub.

## First release

Use a private, access-controlled directory outside the checkout and staging folders. Generate the Ed25519 key **once** and back it up securely. Only the printed public hex belongs in the build environment. Losing the private key requires a new manual bootstrap.

```powershell
node scripts/portable-release.mjs keygen E:\Private\reidom.pem
```

## Each release

Desktop staging uses the original Orbit-verifying bootstrap as its input. Packaging preserves it as `Install-Orbit.cmd`. Check that the root `Start-Reidom.cmd` launches offline without a DLL, then close the app and run `Start-Reidom.cmd --install-orbit` for the optional built-in assistant. Existing DLLs are still verified at startup. Previously published 0.1.3 launchers still bootstrap automatically.

1. Match the desktop Tauri and CLI Cargo versions to the stable tag (e.g. 0.2.0). Set the public key **before** building both apps. Build the binaries and stage both clean flat distributions including their original launch scripts and all dependencies. Never package a used installation or put secrets in staging.
2. Create the output directory separately. Run from the repository root:

```powershell
$env:REIDOM_UPDATE_PUBLIC_KEY = '<64 hex characters from keygen>'
# Build and stage the two portable apps here, then:
node scripts/portable-release.mjs pack E:\Private\reidom.pem Desktop 0.2.0 E:\stage\Reidom-Desktop E:\out
node scripts/portable-release.mjs pack E:\Private\reidom.pem CLI 0.2.0 E:\stage\Reidom-CLI E:\out
```

3. Extract both outputs into fresh writable directories. Run the outer launchers and check the application versions, engine, Orbit bootstrap and CLI web assets. Upload both ZIPs and both raw .zip.sig files unchanged to a draft GitHub Release at kouryu339/reidom. Publish as stable only after all four assets are present. Do not reuse version tags.
4. Verify from a previous signed build. The updater signs the UTF-8 string consisting of the exact ZIP filename, LF, lowercase SHA-256 hex, LF. Only a newer stable release, with matching signature and expected layout, can be installed. Limits: 512 MiB compressed, 1 GiB extracted, 20,000 entries. Only the selected edition is downloaded.

## Recovery

Starting with Desktop 0.1.5, a prepared update or rollback offers **Restart now** or **Later**. Restart waits for edits and saves the project. Stop recording and close the practice room first. If saving fails, the window stays open. If the new app does not open, run the root Start-Reidom.cmd. When upgrading from 0.1.4 or earlier, exit and run that launcher manually. Updating Reidom does not overwrite a separate Skill installation in Codex.

Launch only via the root Start-Reidom.cmd or reidom.cmd. Downloads do not replace running programs. Each update uses a new folder under versions; only the outer launcher is switched. A failed download leaves the old launcher intact. Use Switch back or reidom.cmd update --rollback to swap with the previous folder. If the app cannot start, run the original launcher inside the previous folder (named in the root launcher's first line) or unzip a trusted release into a new location. Rollback switches software, not project data.

Old versions are retained. Before removing older folders, check shortcuts and agent configurations for absolute paths to old tools. After a switch, reconnect agents using the new desktop setup prompt if needed. Never delete the current or previous folder.
