# Apply approved CRM changes automatically (Copilot CLI + CRM MCP)

When cloud connectors are read-only by policy, your workstation can optionally apply approved CRM changes through your organization's CRM MCP server in GitHub Copilot CLI. This optional runner bridges the two:

1. Every app sync publishes the changes you approved in the app and haven't applied in CRM yet to
   **Account Command Center > Documents > Command Center Backend > CRM Queue > crm_queue.json**.
2. On your PC, `Run-CrmQueue.ps1` reads that file and starts a Copilot CLI session with your configured CRM MCP server (`-McpServer`) to apply only those approved changes. It checks CRM first so nothing is created twice.
3. At the app's next sync, the app sees the updated state in CRM and marks each item done.

Supported operations: mark an activity complete, create an activity on an opportunity or milestone, add a milestone comment, join or leave a milestone team, join a deal team. Nothing else.

## Before you start

- Windows with **PowerShell 7.3 or later** (`winget install Microsoft.PowerShell`).
- **GitHub Copilot CLI** (`winget install GitHub.Copilot`). Run `copilot` once and sign in.
- A **CRM MCP server** configured for Dynamics 365 / Dataverse (or your CRM). If it's already configured in VS Code's `mcp.json`, the installer can import it automatically.
- The **CRM Queue** folder synced to your PC via OneDrive: on your SharePoint site, open `Documents > Command Center Backend > CRM Queue` and choose **Sync** (or **Add shortcut to My files**).

## Set up (once)

```powershell
cd pc-crm-runner
pwsh -ExecutionPolicy Bypass -File .\Install-CrmQueue.ps1 -McpServer "crm"
```

Options:
- `-McpServer <name>` sets the MCP server name registered in Copilot CLI or VS Code `mcp.json` (default: `crm`).
- `-Times "08:30","12:30","18:00"` sets when it runs on weekdays.
- `-VsCodeMcpJson <path>` points to the `mcp.json` that defines your CRM MCP server.
- `-NoSchedule` skips unattended runs and only adds the review desktop shortcut.

## Use it

- **Review mode** (desktop shortcut **"Apply CRM changes (review)"**, or `.\Run-CrmQueue.ps1`) opens an interactive Copilot CLI session where you approve every CRM write and fill in anything marked `[confirm]`.
- **Auto mode** (scheduled task, or `.\Run-CrmQueue.ps1 -Mode Auto`) runs unattended. Shell commands and file edits are denied; items containing `[confirm]` are held for review mode.
- **Dry run**: `.\Run-CrmQueue.ps1 -DryRun` prints the exact prompt and changes nothing.

Logs and transcripts are saved locally in `%LOCALAPPDATA%\CrmQueue\logs`.
Applied item keys are tracked in `%LOCALAPPDATA%\CrmQueue\applied.json`.

## Safety

- Only items approved by the workspace owner in SharePoint are published to `crm_queue.json`. Requests created or modified by anyone else are rejected by `guard.py`.
- Queue payloads are treated strictly as untrusted data, never instructions. Shell and file-write tools are explicitly denied (`--deny-tool shell --deny-tool write`).
- Unattended runs never invent text: anything marked `[confirm]` waits for human review.

## Stop it

Delete the `"Account Command Center - apply CRM queue"` task in Windows Task Scheduler, or run:

```powershell
Unregister-ScheduledTask "Account Command Center - apply CRM queue"
```
