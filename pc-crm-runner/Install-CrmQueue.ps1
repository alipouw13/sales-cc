<#
.SYNOPSIS
  One-time workstation setup for applying approved Account Command Center changes to CRM via GitHub Copilot CLI.
.DESCRIPTION
  - Verifies PowerShell 7.3+ and GitHub Copilot CLI.
  - Configures your CRM MCP server for Copilot CLI (imports from VS Code mcp.json if needed).
  - Locates the OneDrive-synced "CRM Queue" folder (crm_queue.json).
  - Registers an optional weekday Windows Scheduled Task (only while signed in) for Auto mode.
  - Creates a desktop shortcut "Apply CRM changes (review)".
.EXAMPLE
  .\Install-CrmQueue.ps1 -McpServer "crm"
  .\Install-CrmQueue.ps1 -Times "08:30","12:30","18:00" -VsCodeMcpJson "C:\path\to\.vscode\mcp.json"
  .\Install-CrmQueue.ps1 -NoSchedule
#>
#Requires -Version 7.3
[CmdletBinding()]
param(
  [string[]]$Times = @("08:30", "18:00"),
  [string]$VsCodeMcpJson,
  [string]$McpServer = "crm",
  [string]$QueueFile,
  [switch]$NoSchedule
)
$ErrorActionPreference = "Stop"
$here  = Split-Path -Parent $MyInvocation.MyCommand.Path
$Home2 = Join-Path $env:LOCALAPPDATA "CrmQueue"
New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
function Ok($m)   { Write-Host "  OK   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  !!   $m" -ForegroundColor Yellow }

Write-Host "`nAccount Command Center - CRM queue setup`n"

# 1. Copilot CLI
if (-not (Get-Command copilot -ErrorAction SilentlyContinue)) {
  Warn "Copilot CLI not found. Install it (winget install GitHub.Copilot), run 'copilot' once to sign in, then run this again."
  exit 1
}
Ok "Copilot CLI found"

# 2. CRM MCP server for Copilot CLI
& copilot mcp get $McpServer *> $null
if ($LASTEXITCODE -eq 0) {
  Ok "Copilot CLI already has the '$McpServer' MCP server"
} else {
  $cands = @($VsCodeMcpJson, (Join-Path $env:APPDATA "Code\User\mcp.json"), (Join-Path $env:APPDATA "Code - Insiders\User\mcp.json")) | Where-Object { $_ -and (Test-Path $_) }
  $srv = $null; $ws = $null
  foreach ($c in $cands) {
    $raw = (Get-Content $c -Raw) -replace '(?m)^\s*//.*$', '' -replace ',(\s*[}\]])', '$1'
    try { $j = $raw | ConvertFrom-Json -AsHashtable } catch { continue }
    $servers = $j.servers ?? $j.mcpServers
    if (-not $servers) { continue }
    $key = if ($servers.ContainsKey($McpServer)) { $McpServer } else { @($servers.Keys | Where-Object { $_ -match 'crm|d365|dynamics|dataverse' }) | Select-Object -First 1 }
    if ($key) {
      $srv = $servers[$key]
      $ws = Split-Path -Parent (Split-Path -Parent (Resolve-Path $c).Path)
      $json = $srv | ConvertTo-Json -Depth 8
      $json = $json.Replace('${workspaceFolder}', ($ws -replace '\\', '\\')).Replace('${userHome}', ($env:USERPROFILE -replace '\\', '\\'))
      $json = [regex]::Replace($json, '\$\{env:([A-Za-z0-9_]+)\}', { param($m) ([Environment]::GetEnvironmentVariable($m.Groups[1].Value) ?? '') -replace '\\', '\\' })
      $srv = $json | ConvertFrom-Json -AsHashtable
      Ok "Found server '$key' in $c (saved for Copilot CLI as '$McpServer')"
      break
    }
    Warn "No '$McpServer' server in $c. Servers there: $($servers.Keys -join ', ')"
  }
  if (-not $srv) {
    Warn "No '$McpServer' MCP server found. Add it via 'copilot mcp add' or pass -VsCodeMcpJson <path>."
  } else {
    $t = "$($srv.type)".ToLower()
    $def = [ordered]@{}
    if ($t -in @("http", "sse") -or $srv.url) {
      $def.type = "http"; $def.url = $srv.url
      if ($srv.headers) { $def.headers = $srv.headers }
    } else {
      $def.type = "local"; $def.command = $srv.command
      $def.args = @(@($srv.args) | ForEach-Object { if ($ws -and $_ -and -not [IO.Path]::IsPathRooted($_) -and $_ -notmatch '^-' -and (Test-Path (Join-Path $ws $_))) { (Resolve-Path (Join-Path $ws $_)).Path } else { $_ } })
      if ($ws -and $def.command -and -not [IO.Path]::IsPathRooted($def.command) -and (Test-Path (Join-Path $ws $def.command))) { $def.command = (Resolve-Path (Join-Path $ws $def.command)).Path }
      if ($srv.env) { $def.env = $srv.env }; if ($srv.cwd) { $def.cwd = $srv.cwd }
    }
    $def.tools = @("*")
    if (($srv | ConvertTo-Json -Depth 6) -match '\$\{input:') { Warn "The VS Code config uses `${input:...} prompts; replace them with concrete values in $Home2\crm-mcp.json." }
    @{ mcpServers = @{ $McpServer = $def } } | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $Home2 "crm-mcp.json")
    Ok "Saved the '$McpServer' server config ($Home2\crm-mcp.json)"
  }
}

# 3. Queue folder
$runner = Join-Path $here "Run-CrmQueue.ps1"
$dry = @("-NoProfile", "-File", $runner, "-DryRun", "-McpServer", $McpServer); if ($QueueFile) { $dry += @("-QueueFile", $QueueFile) }
& pwsh @dry | Out-Null
if ($LASTEXITCODE -eq 3) {
  Warn "Synced 'CRM Queue' folder not found. On your SharePoint site open Documents > Command Center Backend > CRM Queue, choose Sync (or Add shortcut to My files), wait for it to appear in File Explorer, then run this again."
  exit 1
}
$cfg = Get-Content (Join-Path $Home2 "config.json") -Raw | ConvertFrom-Json
$cfg | Add-Member -NotePropertyName "mcp_server" -NotePropertyValue $McpServer -Force
($cfg | ConvertTo-Json) | Set-Content (Join-Path $Home2 "config.json")
Ok "Queue file: $($cfg.queue_file)"

# 4. Scheduled task
if (-not $NoSchedule) {
  $pwsh = (Get-Command pwsh).Source
  $act  = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`" -Mode Auto -McpServer `"$McpServer`"" -WorkingDirectory $here
  $trig = foreach ($t in $Times) { New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At $t }
  $set  = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
  $prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName "Account Command Center - apply CRM queue" -Action $act -Trigger $trig -Settings $set -Principal $prin -Force | Out-Null
  Ok "Scheduled weekdays at $($Times -join ', ') (Task Scheduler > 'Account Command Center - apply CRM queue')"
}

# 5. Desktop shortcut for review mode
$lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Apply CRM changes (review).lnk"
$wsShell = New-Object -ComObject WScript.Shell; $s = $wsShell.CreateShortcut($lnk)
$s.TargetPath = (Get-Command pwsh).Source; $s.Arguments = "-NoExit -NoProfile -ExecutionPolicy Bypass -File `"$runner`" -McpServer `"$McpServer`""; $s.WorkingDirectory = $here; $s.Save()
Ok "Desktop shortcut: Apply CRM changes (review)"

Write-Host "`nDone. Try it now:  .\Run-CrmQueue.ps1 -DryRun   then   .\Run-CrmQueue.ps1`nLogs: $Home2\logs`n"
