#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Local management script for Tockola: start, build, or build and install.

.DESCRIPTION
  Actions:
    start   - run "npm run tauri:dev" (Vite + desktop window, hot reload)
    build   - run "npm run tauri:build" with the updater signing key loaded
    install - build first, then install the freshly built MSI (or NSIS exe)

  "install" deliberately depends on "build": it never installs a stale artifact.
  Builds are always signed. The key is read from TAURI_SIGNING_PRIVATE_KEY or
  from %USERPROFILE%\.tauri\tauri.key; a missing key aborts the build.

  Works with Windows PowerShell 5.1+ and PowerShell 7.

.EXAMPLE
  pwsh scripts/tockola.ps1 start

.EXAMPLE
  pwsh scripts/tockola.ps1 build

.EXAMPLE
  pwsh scripts/tockola.ps1 install

.EXAMPLE
  pwsh scripts/tockola.ps1 install -Installer nsis
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet("start", "build", "install")]
    [string]$Action = "start",

    [ValidateSet("msi", "nsis")]
    [string]$Installer = "msi"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

function Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Info([string]$Message) { Write-Host "    $Message" }
function Fail([string]$Message) { throw $Message }

function Invoke-Npm([string]$Script) {
    Step "npm run $Script"
    & npm run $Script
    if ($LASTEXITCODE -ne 0) { Fail "npm run $Script failed with exit code $LASTEXITCODE" }
}

function Initialize-SigningKey {
    if ($env:TAURI_SIGNING_PRIVATE_KEY) {
        Info "Updater signing key: TAURI_SIGNING_PRIVATE_KEY"
    } else {
        $keyPath = Join-Path $HOME ".tauri/tauri.key"
        if (-not (Test-Path -LiteralPath $keyPath)) {
            Fail "Updater signing key not found at $keyPath; restore it or set TAURI_SIGNING_PRIVATE_KEY."
        }
        $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -LiteralPath $keyPath -Raw).Trim()
        if (-not $env:TAURI_SIGNING_PRIVATE_KEY) { Fail "Updater signing key file is empty: $keyPath" }
        Info "Updater signing key: $keyPath"
    }

    # An explicit empty value keeps tauri build non-interactive. Without it the
    # bundler waits for a password prompt even when the key has no password.
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
        Info "Updater signing key password: empty (set TAURI_SIGNING_PRIVATE_KEY_PASSWORD to override)"
    }
}

function Invoke-Build {
    Initialize-SigningKey
    Invoke-Npm "tauri:build"
    $bundle = Join-Path $root "src-tauri/target/release/bundle"
    if (-not (Test-Path -LiteralPath $bundle)) { Fail "Bundle directory not found after build: $bundle" }
    Info "Bundle directory: $bundle"
}

function Get-InstallerPath([string]$Kind) {
    $dir = if ($Kind -eq "msi") {
        Join-Path $root "src-tauri/target/release/bundle/msi"
    } else {
        Join-Path $root "src-tauri/target/release/bundle/nsis"
    }
    $filter = if ($Kind -eq "msi") { "*.msi" } else { "*-setup.exe" }
    $file = Get-ChildItem -LiteralPath $dir -Filter $filter -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending |
        Select-Object -First 1
    if (-not $file) { Fail "No $Kind installer found in $dir" }
    return $file.FullName
}

function Invoke-Install([string]$Kind) {
    $installer = Get-InstallerPath $Kind
    $running = @(Get-Process -Name tockola -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0) {
        Fail "Tockola is running (PID(s): $($running.Id -join ', ')). Close it before installing."
    }

    Step "Installing ${Kind}: $(Split-Path -Path $installer -Leaf)"
    if ($Kind -eq "msi") {
        $msiArgs = @("/i", "`"$installer`"", "/passive", "/norestart")
        $process = Start-Process -FilePath "msiexec.exe" -ArgumentList $msiArgs -Wait -PassThru
        $code = $process.ExitCode
        if ($code -ne 0 -and $code -ne 3010) {
            Fail "msiexec failed with exit code $code (3010 means reboot required and is treated as success)."
        }
        if ($code -eq 3010) { Info "Installer reports that a reboot is required." }
    } else {
        $process = Start-Process -FilePath $installer -ArgumentList @("/S") -Wait -PassThru
        if ($process.ExitCode -ne 0) { Fail "NSIS installer failed with exit code $($process.ExitCode)" }
    }
    Info "Installation finished."
}

switch ($Action) {
    "start"   { Invoke-Npm "tauri:dev" }
    "build"   { Invoke-Build }
    "install" { Invoke-Build; Invoke-Install $Installer }
}
