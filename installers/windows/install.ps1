<#
.SYNOPSIS
    Downloads, verifies (SHA-256), and installs RepoScope Desktop (v2.2.0) for Windows x64.

.DESCRIPTION
    Fetches RepoScope-Setup-Windows-x64.exe and SHA256SUMS from GitHub Releases,
    verifies the SHA-256 digest before execution, and launches the Inno Setup
    installer (interactively or silently with -Silent).

.PARAMETER Silent
    Run the installer unattended (/VERYSILENT /NORESTART /CLOSEAPPLICATIONS).

.PARAMETER DryRun
    Show what would be downloaded and executed without modifying the system.

.PARAMETER ReleaseBaseUrl
    Override the base URL for release downloads.

.EXAMPLE
    irm https://raw.githubusercontent.com/petrucco15-sudo/reposcope-web-render/main/installers/windows/install.ps1 | iex

.EXAMPLE
    .\install.ps1 -Silent
#>
[CmdletBinding()]
param(
    [switch]$Silent,
    [switch]$DryRun,
    [string]$ReleaseBaseUrl = "https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest/download"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Ensure TLS 1.2 on Windows PowerShell 5.1
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$InstallerVersion = "2.2.0"
$ArtifactName = "RepoScope-Setup-Windows-x64.exe"
$BaseUrl = $ReleaseBaseUrl.TrimEnd("/")
$InstallerUrl = "$BaseUrl/$ArtifactName"
$SumsUrl = "$BaseUrl/SHA256SUMS"

if ($DryRun) {
    Write-Host "[dry-run] Target version: v$InstallerVersion"
    Write-Host "[dry-run] Installer URL : $InstallerUrl"
    Write-Host "[dry-run] Checksums URL : $SumsUrl"
    if ($Silent) {
        Write-Host "[dry-run] Install args  : /VERYSILENT /NORESTART /CLOSEAPPLICATIONS"
    } else {
        Write-Host "[dry-run] Install args  : (interactive wizard)"
    }
    return
}

$TempDir = Join-Path ([IO.Path]::GetTempPath()) ("reposcope-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $InstallerPath = Join-Path $TempDir $ArtifactName
    $SumsPath = Join-Path $TempDir "SHA256SUMS"

    Write-Host "Downloading $ArtifactName..."
    Invoke-WebRequest -Uri $InstallerUrl -OutFile $InstallerPath -UseBasicParsing

    Write-Host "Downloading SHA256SUMS..."
    Invoke-WebRequest -Uri $SumsUrl -OutFile $SumsPath -UseBasicParsing

    $ExpectedHash = $null
    foreach ($line in Get-Content -Path $SumsPath) {
        $trimmed = $line.Trim()
        if (-not $trimmed) { continue }
        if ($trimmed -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
            $hash = $Matches[1].ToLowerInvariant()
            $file = [IO.Path]::GetFileName($Matches[2].Trim())
            if ($file -eq $ArtifactName) {
                $ExpectedHash = $hash
                break
            }
        }
    }

    if (-not $ExpectedHash) {
        throw "Checksum entry for '$ArtifactName' was not found in SHA256SUMS."
    }

    $ActualHash = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualHash -ne $ExpectedHash) {
        throw "SHA-256 mismatch for $ArtifactName! Expected $ExpectedHash, got $ActualHash."
    }

    Write-Host "SHA-256 verified: $ActualHash"

    if ($Silent) {
        $InstallArgs = @("/VERYSILENT", "/NORESTART", "/CLOSEAPPLICATIONS")
        Write-Host "Running silent installation..."
        $Process = Start-Process -FilePath $InstallerPath -ArgumentList $InstallArgs -Wait -PassThru
    } else {
        Write-Host "Launching RepoScope installer..."
        $Process = Start-Process -FilePath $InstallerPath -Wait -PassThru
    }
    if ($Process.ExitCode -ne 0) {
        throw "Installer exited with code $($Process.ExitCode)."
    }

    Write-Host "RepoScope installed successfully."
}
finally {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
