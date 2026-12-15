param(
    [string]$AiFrameworkDir,
    [string]$OrbitRuntimeLibrary,
    [switch]$RebuildMidiTools
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Pin = Get-Content -Raw -LiteralPath (Join-Path $RepoRoot 'config/orbit-runtime.lock.json') | ConvertFrom-Json
$ExpectedVersion = $Pin.runtime_version
$ExpectedAbi = $Pin.abi_version
$ReleaseRoot = Join-Path $RepoRoot "build/orbit-release/$($Pin.release_tag)"
$RuntimeRoot = Join-Path $ReleaseRoot ([IO.Path]::GetFileNameWithoutExtension($Pin.windows_x64.archive))
$SdkManifest = Join-Path $ReleaseRoot "orbit-runtime-sdk-$($Pin.release_tag)/sdk/release_manifest.json"
$BinDir = Join-Path $RepoRoot "bin"
$TargetRuntime = Join-Path $BinDir "agent_runtime.dll"
$TargetRelease = Join-Path $BinDir "orbit-runtime-release.json"
$ToolTarget = Join-Path $RepoRoot "apps\studio-web\src-tauri\binaries\reidom-midi-tools-x86_64-pc-windows-msvc.exe"

if (-not $OrbitRuntimeLibrary) { $OrbitRuntimeLibrary = Join-Path $RuntimeRoot "bin/agent_runtime.dll" }
if (-not $AiFrameworkDir) { $AiFrameworkDir = Join-Path $ReleaseRoot "orbit-runtime-$($Pin.release_commit)" }
$ToolStamp = Join-Path $RepoRoot "build/midi-tools-sidecar/orbit-release.json"
$ExistingRelease = if (Test-Path -LiteralPath $TargetRelease) { Get-Content -Raw $TargetRelease | ConvertFrom-Json } else { $null }
$AlreadyStaged = (Test-Path -LiteralPath $TargetRuntime) -and $ExistingRelease -and
    $ExistingRelease.release_tag -eq $Pin.release_tag -and $ExistingRelease.runtime_version -eq $ExpectedVersion -and
    $ExistingRelease.abi_version -eq $ExpectedAbi -and
    (Get-FileHash -LiteralPath $TargetRuntime -Algorithm SHA256).Hash -ieq $Pin.windows_x64.library_sha256
$ToolRelease = if (Test-Path -LiteralPath $ToolStamp) { Get-Content -Raw -LiteralPath $ToolStamp | ConvertFrom-Json } else { $null }
$ToolStaged = (Test-Path -LiteralPath $ToolTarget) -and $ToolRelease -and $ToolRelease.release_commit -eq $Pin.release_commit -and
    (Get-FileHash -LiteralPath $ToolTarget -Algorithm SHA256).Hash -ieq $ToolRelease.sha256

if (-not $AlreadyStaged) {
    if (-not (Test-Path -LiteralPath $SdkManifest)) {
        throw "Official Orbit SDK manifest is missing. Run scripts/fetch-orbit-runtime-release.ps1."
    }
    $Manifest = Get-Content -Raw -LiteralPath $SdkManifest | ConvertFrom-Json
    if ($Manifest.release_tag -ne $Pin.release_tag -or $Manifest.runtime_version -ne $ExpectedVersion -or
        $Manifest.abi_version -ne $ExpectedAbi -or $Manifest.assets.'windows-x86_64'.sha256 -ine $Pin.windows_x64.archive_sha256) {
        throw "Expected Orbit Runtime $ExpectedVersion / ABI $ExpectedAbi, got $($Manifest.runtime_version) / $($Manifest.abi_version)."
    }
    if (-not $OrbitRuntimeLibrary -or -not (Test-Path -LiteralPath $OrbitRuntimeLibrary)) {
        throw "Orbit Runtime $ExpectedVersion library is missing: $OrbitRuntimeLibrary"
    }
    if ((Get-FileHash -LiteralPath $OrbitRuntimeLibrary -Algorithm SHA256).Hash -ine $Pin.windows_x64.library_sha256) {
        throw "The DLL does not match the official $($Pin.release_tag) bytes."
    }
}

if ($RebuildMidiTools -or -not $ToolStaged) {
    $PinnedToolSource = Join-Path $ReleaseRoot "orbit-runtime-$($Pin.release_commit)"
    if (-not (Test-Path -LiteralPath $PinnedToolSource) -or
        -not (Test-Path -LiteralPath $AiFrameworkDir) -or
        (Resolve-Path -LiteralPath $AiFrameworkDir).Path -ne (Resolve-Path -LiteralPath $PinnedToolSource).Path) {
        throw "A formal desktop build requires the pinned RPC SDK. Run scripts/fetch-orbit-runtime-release.ps1."
    }
    & (Join-Path $PSScriptRoot "build-midi-tools-sidecar.ps1") -AiFrameworkDir $AiFrameworkDir
}
if (-not (Test-Path -LiteralPath $ToolTarget) -or -not (Test-Path -LiteralPath $ToolStamp)) {
    throw "MIDI tool service has not been staged: $ToolTarget"
}

if (-not $AlreadyStaged) {
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
    Copy-Item -LiteralPath $OrbitRuntimeLibrary -Destination $TargetRuntime -Force
    $Hash = (Get-FileHash -LiteralPath $TargetRuntime -Algorithm SHA256).Hash.ToLowerInvariant()
    [ordered]@{
        schema = "reidom-orbit-runtime-release/v1"
        runtime_version = $ExpectedVersion
        release_tag = $Pin.release_tag
        release_commit = $Pin.release_commit
        native_build_commit = $Pin.native_build_commit
        abi_version = $ExpectedAbi
        library = "agent_runtime.dll"
        sha256 = $Hash
    } | ConvertTo-Json | Set-Content -LiteralPath $TargetRelease -Encoding UTF8
}

Write-Output "Orbit Runtime v$ExpectedVersion staged for Reidom desktop."
Write-Output "MIDI tool service staged for Reidom desktop."
