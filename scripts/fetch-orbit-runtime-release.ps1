$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Pin = Get-Content -Raw -LiteralPath (Join-Path $RepoRoot 'config/orbit-runtime.lock.json') | ConvertFrom-Json
$Root = Join-Path $RepoRoot "build/orbit-release/$($Pin.release_tag)"
New-Item -ItemType Directory -Force -Path $Root | Out-Null

function Get-VerifiedArchive([string]$Name, [string]$Url, [string]$Sha256) {
    $Archive = Join-Path $Root $Name
    if (-not (Test-Path -LiteralPath $Archive)) {
        $Partial = "$Archive.partial"
        Invoke-WebRequest -Uri $Url -OutFile $Partial
        if ((Get-FileHash -LiteralPath $Partial -Algorithm SHA256).Hash -ine $Sha256) {
            throw "SHA-256 mismatch for $Name. The downloaded file was not activated."
        }
        Move-Item -LiteralPath $Partial -Destination $Archive
    }
    if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ine $Sha256) {
        throw "Cached archive hash mismatch: $Archive"
    }
    return $Archive
}

function Expand-Verified([string]$Archive, [string[]]$Entries = @()) {
    & tar -xf $Archive -C $Root @Entries
    if ($LASTEXITCODE -ne 0) { throw "Cannot extract $Archive" }
}

$Base = "https://github.com/$($Pin.repository)/releases/download/$($Pin.release_tag)"
$Windows = Get-VerifiedArchive $Pin.windows_x64.archive "$Base/$($Pin.windows_x64.archive)" $Pin.windows_x64.archive_sha256
$Sdk = Get-VerifiedArchive $Pin.host_sdk.archive "$Base/$($Pin.host_sdk.archive)" $Pin.host_sdk.archive_sha256
$SourceName = "orbit-runtime-source-$($Pin.release_commit).tar.gz"
$Source = Get-VerifiedArchive $SourceName "https://codeload.github.com/$($Pin.repository)/tar.gz/$($Pin.release_commit)" $Pin.source_archive_sha256
Expand-Verified $Windows
Expand-Verified $Sdk
$Prefix = "orbit-runtime-$($Pin.release_commit)"
Expand-Verified $Source @("$Prefix/sdk/rpctools/python", "$Prefix/corework/proto/corework_agent_tool_v1.proto")
Write-Output "Verified and prepared Orbit Runtime $($Pin.release_tag): $Root"
