# Account Command Center for Microsoft 365 Copilot

A personal account intelligence, deal execution, and meeting preparation workspace built natively on **Microsoft 365 Copilot** - combining:
1. **M365 Copilot Declarative Agent** (`m365-agent/`) for grounded Q&A across SharePoint, Outlook, Teams, and Calendar directly inside Copilot Chat.
2. **M365 Copilot App Builder** (`app/`) for an interactive React dashboard (accounts, pipeline, stakeholders, tech stack, usage trends, meeting prep, follow-ups, and app health).
3. **M365 Copilot Cowork** (`backend/`) for scheduled background syncs, meeting briefs, call-note distillation, and draft-only email preparation.

Every customer-facing email is saved strictly as an **Outlook Draft** for human review, and **CRM records are read-only** during automated background runs.

## What it looks like

### Accounts - usage trends, spike alerts, stakeholder map & architecture
![Accounts workspace showing monthly usage trend, spike alerts, and open commitments](./docs/images/accounts-overview.svg)

### Calendar - customer meetings & grounded meeting prep
![Calendar schedule and grounded meeting prep brief](./docs/images/calendar-prep.svg)

## Key capabilities

| Capability | How it works |
|---|---|
| **M365 Copilot Declarative Agent** | Upload `dist/m365-declarative-agent.zip` in M365 Copilot or deploy with Microsoft 365 Agents Toolkit (`m365-agent/`) |
| **Pluggable CRM sync (Dynamics 365 Sales out of the box)** | `crm_refresh.py`, `crm_activities.py`, `team_truth.py`, `deal_gaps.py`, driven by `config/crm_schema.json` |
| **Activity & milestone suggestions** | Weekly look-ahead & catch-up suggestions; approve in the app and verify via `crm_apply.py` or optional `pc-crm-runner/` |
| **Stakeholder & influence mapping** | `stake_refresh.py` syncs contacts, buying roles, and reporting lines from CRM while preserving manual refinements |
| **Call notes, OneNote & To Do sync** | Captures call summaries from transcripts/chats and syncs OneNote account notebooks via `notebook_sync.py` |
| **Follow-up tracking & reply drafting** | Groups deliverables, researches open technical questions, and creates **Outlook Drafts** (`REPLY_RUNBOOK.md`) |
| **Automatic & one-click meeting prep** | `auto_prep_plan.py` + `auto_prep_send.py` email grounded briefs to the workspace owner before external customer calls |
| **Usage telemetry & spike alerts (optional)** | `consumption_refresh.py` queries customer-configured Power BI semantic models via `config/telemetry_schema.json` |
| **Configurable tech stack & competitive footprint** | `tech_catalog.py` + `tech_stack.py`, driven by `config/product_catalog.json` |
| **Account Memory & Ask Account Brain** | Distills older notes into durable facts (`memory_plan.py`) and answers questions with `[S#]` / `[W#]` Work IQ citations |
| **App Health & anti-throttling diagnostics** | Live HTTP 429/gateway telemetry, queue latency, and SharePoint 5,000-row index checks (`health.tsx`, `sp_shim.py`) |
| **Account handoff & customer-safe demo mode** | One-click Word brief + JSON data pack (`handoff_pack.py`), plus fictional demo accounts (`seed_demo.py`) |

## Deploy in Microsoft 365 Copilot (2 paths - use either or both)

### Path A: Deploy the M365 Copilot Declarative Agent (3 minutes)
```bash
python setup/configure.py
```
This writes your gitignored `my_setup.json` and builds:
- `dist/m365-declarative-agent.zip` - upload directly in **Microsoft 365 Copilot > Apps > Manage your apps > Upload an app** (or deploy via **Microsoft 365 Agents Toolkit** in `m365-agent/`).
- `dist/account-command-center-cowork.zip` - clean bundle ready to attach to **Copilot Cowork**.

### Path B: Full Command Center App + Scheduled Cowork Sync (~35 minutes)
1. Create a **private** SharePoint site (only you as owner/member).
2. Start a new **Copilot Cowork** task, attach `dist/account-command-center-cowork.zip` (or this repo), fill in the top block of **[setup/bootstrap_prompt.md](./setup/bootstrap_prompt.md)**, and paste it.
3. Approve the one-time M365 permission prompts. Cowork provisions the 29 SharePoint lists + indexes, publishes your App Builder app, configures the hourly schedule, and runs your initial sync.

Full step-by-step instructions: **[docs/SETUP.md](./docs/SETUP.md)**.

## Customer extensibility (zero code edits required)
All terminology, CRM entities/columns, Power BI DAX queries, product catalogs, and weekly KPI rubrics are externalized into JSON configuration files under `config/`:
- `config/cc_config.template.json` - Branding labels (`app_title`, `crm_label`, `activity_label`, `usage_label`, `vendor_name`), owner, site, schedule, and optional connectors
- `config/crm_schema.json` - Standard Dynamics 365 Sales schema out of the box, with pluggable mappings for custom Dataverse tables or SQL-backed CRMs
- `config/telemetry_schema.json` - Optional Power BI semantic model DAX queries and column mappings
- `config/product_catalog.json` - Primary solution portfolio, workload rules, and competitor/legacy catalog
- `config/role_rubric.json` - Weekly impact summary rubric

See **[docs/EXTENSIBILITY.md](./docs/EXTENSIBILITY.md)** for adapter recipes.

## Public repository safety & verification
Before publishing or pushing updates to a public repository, run:

```bash
python setup/verify_public_ready.py
```

If your local working clone contains older internal commits in `.git` history, export a clean single-commit repository with:

```powershell
pwsh -File .\setup\Publish-PublicRepo.ps1 -TargetDir "C:\temp\account-command-center-public"
```

## Repository layout
```text
m365-agent/          M365 Copilot Declarative Agent (Agents Toolkit v1.8 + appPackage/)
app/                 M365 Copilot App Builder React frontend overlay
backend/scripts/     Config-driven Python sync & automation scripts
backend/prompts/     Cowork scheduled-task, trigger, and news briefing templates
backend/runbooks/    Grounded meeting-prep, reply-drafting, memory, and Account Brain runbooks
config/              Extensible JSON schemas (lists, CRM, Power BI telemetry, catalog, role rubric)
setup/               configure.py, build_package.py, sync_app_config.py, verify_public_ready.py, bootstrap_prompt.md
pc-crm-runner/       Optional workstation runner to apply approved CRM changes via Copilot CLI + CRM MCP
demo/                Fictional customer-safe demo dataset (Contoso, Fabrikam, Northwind, Woodgrove)
docs/                SETUP, EXTENSIBILITY, ARCHITECTURE, SECURITY, HANDOFF
```

## Documentation
- **[Setup Guide](./docs/SETUP.md)**
- **[Customer Extensibility Guide](./docs/EXTENSIBILITY.md)**
- **[Architecture](./docs/ARCHITECTURE.md)**
- **[Security & Data Handling](./docs/SECURITY.md)**
- **[Account Handoff Guide](./docs/HANDOFF.md)**
- **[Changelog](./CHANGELOG.md)**
