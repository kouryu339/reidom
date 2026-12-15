param(
    [string]$AiFrameworkDir = $env:AI_FRAMEWORK_DIR
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

if (-not $AiFrameworkDir) {
    $Pin = Get-Content -Raw -LiteralPath (Join-Path $RepoRoot 'config/orbit-runtime.lock.json') | ConvertFrom-Json
    $AiFrameworkDir = Join-Path $RepoRoot "build/orbit-release/$($Pin.release_tag)/orbit-runtime-$($Pin.release_commit)"
}
if (-not (Test-Path -LiteralPath $AiFrameworkDir -PathType Container)) {
    throw "Fetch the pinned Orbit release or pass -AiFrameworkDir."
}
if (-not $env:REIDOM_ORBIT_TOKEN) {
    throw "For isolated dev, set REIDOM_ORBIT_TOKEN and supply it with project_id in the trusted Orbit tool host context. For desktop usage, let Tauri launch the service."
}

$env:REIDOM_BRIDGE_DIR = Join-Path $RepoRoot "data\bridge"
$env:REIDOM_ENGINE_ENDPOINT = if ($env:REIDOM_ENGINE_ENDPOINT) { $env:REIDOM_ENGINE_ENDPOINT } else { "127.0.0.1:47120" }
$env:COREWORK_AGENT_TOOL_PROTO = Join-Path $AiFrameworkDir "corework\proto\corework_agent_tool_v1.proto"
$ToolSdk = Join-Path $AiFrameworkDir "sdk\rpctools\python"
$env:PYTHONPATH = @(
    $ToolSdk,
    (Join-Path $RepoRoot "services\midi-tools\src"),
    $env:PYTHONPATH
) -join [IO.Path]::PathSeparator

uv run --with-editable $ToolSdk --package reidom-midi-tools reidom-midi-tools
