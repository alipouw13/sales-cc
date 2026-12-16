<#
.SYNOPSIS
  Creates a clean, single-commit Git repository export with zero historical commit leaks,
  verified with `setup/verify_public_ready.py --strict-git`, ready to push to a public GitHub remote.

.DESCRIPTION
  Your local working repository may contain older commits (prior to sanitization) or gitignored
  `local_overlays/` files. Pushing the existing `.git` history directly to a public remote would
  expose those historical commits. This script:
    1. Runs `python setup/verify_public_ready.py` on the current working tree.
    2. Copies only clean, public-safe files into `-TargetDir` (excluding `.git/`, `local_overlays/`,
       `*.local.*`, `my_setup.json`, `dist/`, `node_modules/`).
    3. Initializes a fresh `main` branch with a single initial commit.
    4. Runs `python setup/verify_public_ready.py --strict-git` inside `-TargetDir` to guarantee
       zero leaks in both files and `.git` history.
    5. Optionally sets `-RemoteUrl` (and pushes only if `-Push` is passed).

.EXAMPLE
  pwsh -File .\setup\Publish-PublicRepo.ps1 -TargetDir "C:\temp\account-command-center-public"
  pwsh -File .\setup\Publish-PublicRepo.ps1 -TargetDir "C:\temp\account-command-center-public" -RemoteUrl "https://github.com/your-org/account-command-center.git"
#>
#Requires -Version 7.0
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$TargetDir,
  [string]$RemoteUrl,
  [string]$Branch = "main",
  [string]$CommitMessage = "Initial public release: Account Command Center for Microsoft 365 Copilot",
  [switch]$Push
)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

Write-Host "`n[1/4] Verifying current working tree..." -ForegroundColor Cyan
& python (Join-Path $RepoRoot "setup\verify_public_ready.py")
if ($LASTEXITCODE -ne 0) { throw "Working tree failed public-readiness check. Fix reported items before exporting." }

if (Test-Path $TargetDir) {
  throw "Target directory '$TargetDir' already exists. Choose a new folder path so nothing is overwritten."
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$ExcludeDirs = @(".git", "local_overlays", "dist", "node_modules", "__pycache__", ".pytest_cache", ".venv", "venv", "build")
$ExcludeFiles = @("my_setup.json", ".env.dev", ".env.local", ".DS_Store", "Thumbs.db")

Write-Host "[2/4] Exporting clean files to $TargetDir..." -ForegroundColor Cyan
Get-ChildItem -Path $RepoRoot -Recurse -Force | ForEach-Object {
  $rel = [IO.Path]::GetRelativePath($RepoRoot, $_.FullName)
  $parts = $rel -split '[\\/]'
  if ($parts | Where-Object { $ExcludeDirs -contains $_ }) { return }
  if ($_.PSIsContainer) { return }
  if ($ExcludeFiles -contains $_.Name) { return }
  if ($_.Name -like "*.local.json" -or $_.Name -like "*.local.md" -or $_.Name -like "*.pyc") { return }

  $dest = Join-Path $TargetDir $rel
  $destParent = Split-Path -Parent $dest
  if (-not (Test-Path $destParent)) { New-Item -ItemType Directory -Force -Path $destParent | Out-Null }
  Copy-Item -Path $_.FullName -Destination $dest -Force
}

Write-Host "[3/4] Initializing clean single-commit Git repository..." -ForegroundColor Cyan
Push-Location $TargetDir
try {
  & git init -b $Branch | Out-Null
  & git add -A
  & git commit -m $CommitMessage | Out-Null

  Write-Host "[4/4] Running strict public + git-history verification..." -ForegroundColor Cyan
  & python (Join-Path $TargetDir "setup\verify_public_ready.py") --strict-git
  if ($LASTEXITCODE -ne 0) { throw "Strict verification failed in exported repository!" }

  if ($RemoteUrl) {
    & git remote add origin $RemoteUrl
    Write-Host "Configured remote 'origin' -> $RemoteUrl" -ForegroundColor Green
    if ($Push) {
      & git push -u origin $Branch
    } else {
      Write-Host "Ready to push: cd `"$TargetDir`" ; git push -u origin $Branch" -ForegroundColor Green
    }
  } else {
    Write-Host "Clean public repository ready at: $TargetDir" -ForegroundColor Green
  }
} finally {
  Pop-Location
}
