# Changelog

## 1.0.0 - Public & Customer-Extensible Release for Microsoft 365 Copilot

### Highlights
- **Microsoft 365 Copilot Declarative Agent (`m365-agent/`)**: Added a ready-to-deploy M365 Copilot Declarative Agent (`manifest.json`, `declarativeAgent.json`, `instruction.txt`, and M365 Agents Toolkit `m365agents.yml`) grounded in SharePoint, Email, Teams, Meetings, People, and Web Search.
- **One-Command Configuration & Packaging (`setup/`)**:
  - `setup/configure.py` interactively or non-interactively generates `my_setup.json`, syncs `app/src/data/owner.ts`, and builds deployment zips.
  - `setup/build_package.py` produces `dist/m365-declarative-agent.zip` and `dist/account-command-center-cowork.zip`.
  - `setup/verify_public_ready.py` and `setup/Publish-PublicRepo.ps1` verify zero proprietary data leaks, schema consistency, and clean git history before public release.
- **Customer-Extensible Schemas (`config/`)**:
  - Added `config/crm_schema.json` (Dynamics 365 Sales out-of-the-box default with pluggable entity, column, choice, and custom milestone/deal-team mappings).
  - Added `config/telemetry_schema.json` (optional Power BI semantic model DAX queries and column mappings).
  - Added `config/product_catalog.json` (configurable primary portfolio, workload mappings, and competitor/legacy catalog).
  - Added `config/role_rubric.json` (configurable weekly KPI and impact rubric).
- **Vendor-Neutral Backend, UI & Workstation Runner**:
  - Refactored CRM sync scripts (`crm_refresh.py`, `crm_activities.py`, `crm_apply.py`, `crm_queue_publish.py`) and SharePoint schema (`Activities`, `ServiceUsage`, `UsagePillars`).
  - Added configurable UI branding and optional CRM deep links (`app/src/data/owner.ts`, `app/src/data/crm.ts`, `app/src/components/crm-link.tsx`).
  - Replaced workstation queue runner with `pc-crm-runner/` supporting any customer CRM MCP server in GitHub Copilot CLI.
- **Core Platform Capabilities**:
  - Grounded **Ask Account Brain** (`[S#]` SharePoint + `[W#]` Microsoft 365 Work IQ citations) and durable **Account Memory**.
  - Automated meeting prep briefs, call-note ingestion, OneNote/To Do sync, stakeholder influence map, and draft-only email replies.
  - Built-in **App Health & Throttling** diagnostics (`health.tsx`, `sp_shim.py`, `query-client.ts`) for HTTP 429 backoff, queue latency, and SharePoint 5,000-row index checks.
