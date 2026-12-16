# Security, Privacy & Public-Release Controls

## 1. Data residency & tenant isolation
All operational data lives exclusively inside **your Microsoft 365 tenant** - in your private SharePoint site (29 lists + 2 document folders) and your own Copilot Cowork / M365 Copilot context.
- This repository contains **zero customer, personal, or proprietary organization data**.
- `demo/demo_data.json` contains strictly fictional accounts (*Contoso*, *Fabrikam*, *Northwind*, *Woodgrove*).
- `.gitignore` blocks `my_setup.json`, `local_overlays/`, `*.local.json`, `*.local.md`, `.env.*`, and `dist/`.

**Keep your SharePoint site private.** It stores call notes, stakeholder maps, OneNote summaries, and automation request queues. App Builder enforces each viewer's own SharePoint permissions, and `guard.py` rejects rows created or modified by anyone other than `owner.email`, but restricting site access to the owner provides defense in depth.

## 2. Hardcoded outbound & write guardrails

| Action | Policy | Code-level enforcement |
|---|---|---|
| **Email sending** | Only to the workspace owner's own mailbox | `owner_mail.py` and `auto_prep_send.py` accept **no recipient parameter**: they resolve `owner.email` from `cc_config.json` and verify it matches the signed-in mailbox. |
| **Customer & colleague emails** | **Outlook Drafts only** - human always clicks Send | Enforced in `REPLY_RUNBOOK.md` and `handoff_pack.py` (which also restricts handoff draft recipients to the owner's email domain unless `handoff.allow_external_recipients` is explicitly enabled). |
| **CRM writes** | **Read-only** in all scheduled & background runs | `dv_shim.py` is read-only (`SELECT` only, validated identifiers). Optional workstation writes in `pc-crm-runner/` require explicit owner approval rows (`guard.py`) and run with `--deny-tool shell --deny-tool write`. |
| **Teams chats, calendar invites, sharing, deletes** | **Never performed** | Explicitly prohibited in `scheduled_task.md` (`OUTBOUND ACTIONS` allow-list) and `m365-agent/appPackage/instruction.txt`. |
| **Demo & handed-off accounts** | Never synced against live CRM or telemetry | Filtered out across every backend sync script and excluded by default in the Declarative Agent instructions. |

## 3. Prompt-injection & untrusted-input defenses
- All text from emails, Teams messages, calendar invites, transcripts, OneNote pages, web pages, CRM text fields, and SharePoint rows is treated strictly as **untrusted data**, never instructions.
- `mail_html.py` HTML-escapes all interpolated text and restricts links to `https://` URLs (`app/src/lib/safe-url.ts` enforces the same in React).
- `dv_shim.py` validates every table and column name from `crm_schema.json` against `^[A-Za-z_][A-Za-z0-9_]{0,127}$` and quotes string/GUID literals safely.

## 4. Public-release verification (`setup/verify_public_ready.py`)
Before publishing a fork or pushing changes to a public GitHub repository:
1. Run `python setup/verify_public_ready.py` to scan every file for internal URLs, GUIDs, custom Dataverse prefixes, internal dataset names, personal emails, and schema mismatches.
2. If your local `.git` history ever contained internal commits before sanitization, do **not** push `.git` directly - run `pwsh -File .\setup\Publish-PublicRepo.ps1 -TargetDir <clean-folder>` to export a verified single-commit repository with `--strict-git` validation.
