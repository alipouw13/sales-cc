# Architecture

```text
               ┌─────────── Microsoft 365 Copilot Chat / Teams ───────────┐
               │ Declarative Agent (m365-agent/)                          │
               │ Grounded in SharePoint lists + Email + Teams + Meetings  │
               └────────────────────────────▲─────────────────────────────┘
                                            │ read
            ┌────────────── Copilot Cowork task (yours) ───────────────┐  │
 CRM ──read▶│ Scheduled task, Sun–Fri hourly 7:00–18:00 (your zone)    │  │
 Outlook ◀─▶│   07:00 & 17:00: main runs   other hours: quick checks   │  │
 Teams/Files│   └─ runs backend/scripts/*.py and the four runbooks     │  │
 OneNote ──▶│ Optional triggers: news email → News tab; instant buttons│  │
 Power BI ─▶│                                                          │  │
            └───────────────┬──────────────────────────────────────────┘  │
                            │ read/write                                  │
                  ┌─────────▼─────────┐        ┌──────────────────────┐   │
                  │ SharePoint lists  │◀──────▶│ App Builder app      │───┘
                  │ (29, your site)   │  live  │ (React, your login)  │
                  └───────────────────┘        └──────────────────────┘
```

## Core design principles
* **SharePoint lists are the state layer.** List names carry a stable suffix (`<Name>-6e94e684`) so the App Builder frontend works identically on every user's private SharePoint site. Definitions live in `config/lists_schema.json`, and filter columns are indexed so queries stay fast past SharePoint's 5,000-row view threshold.
* **Three M365 Copilot surfaces sharing one source of truth.**
  1. **Declarative Agent (`m365-agent/`)** gives instant conversational access in M365 Copilot Chat, Teams, and Outlook.
  2. **App Builder (`app/`)** provides the visual multi-tab workspace (Dashboard, Calendar, News, Accounts, Usage, Activities, Follow-ups, Replies, Impact, Suggestions, App health).
  3. **Cowork (`backend/`)** runs scheduled ingestion, prep briefs, memory distillation, and request queues.
* **UI buttons queue rows; they never call external APIs directly.** Clicking *Sync now*, *Help me prep*, *Research & draft reply*, or *Hand off account* writes a SharePoint request row (`SyncRuns`, `PrepRequests`, `ReplyRequests`, `HandoffRequests`). The next Cowork check claims waiting rows via `requests_check.py`.
* **CRM is read-only during scheduled runs.** `dv_shim.py` queries CRM via `config/crm_schema.json`. Approved changes are confirmed on the next sync (`crm_apply.py`) or optionally applied from the user's workstation via `pc-crm-runner/`.
* **Idempotent upserts.** Every sync script upserts on deterministic natural keys (CRM GUIDs, calendar `MeetingKey`, `ItemKey`) so retries never create duplicates.

## Platform limits & resilience
| Limit | Mitigation |
|---|---|
| ~600s script tool-call budget | Batched `prefetch()` reads; `consumption_refresh.py` supports `resume_run_id` continuation |
| Consecutive SQL refusals disable session SQL | `dv_shim.py` halts CRM SQL immediately after 1 refusal and keeps SharePoint reads on Microsoft Graph |
| Per-user SharePoint throttling (HTTP 429) | `sp_shim.py` caches lists per run, paces writes (`0.4s`), honors `Retry-After`, and falls back to `ListListItems`; browser TanStack Query backs off 20–90s with jitter |
| SharePoint 5,000-row view threshold | `provision_lists.py` indexes all filter columns; frontend queries one account or one month at a time |

## Backend scripts (`backend/scripts/`)
| Script | Responsibility | Writes |
|---|---|---|
| `preflight.py` | End-to-end readiness check across SharePoint, CRM, mailbox, and Power BI | `cc_config.json` (on request) |
| `crm_refresh.py`, `team_truth.py`, `crm_activities.py`, `deal_gaps.py` | Syncs accounts, opportunities, milestones, deal teams, activities, and deal-team gaps via `crm_schema.json` | SharePoint lists |
| `stake_refresh.py`, `met_contacts.py` | Syncs CRM contacts, buying roles, reporting lines, and met-contact history | `People`, `OpportunityPeople` |
| `crm_apply.py`, `crm_queue_publish.py` | Confirms applied CRM updates and publishes `crm_queue.json` for `pc-crm-runner/` | Lists, `CRM Queue` folder |
| `calendar_sync.py`, `notebook_sync.py` | Syncs Outlook calendar events, OneNote account pages, and Microsoft To Do items | `Calendar`, `NotebookPages`, `TodoItems` |
| `auto_prep_plan.py`, `auto_prep_send.py` | Builds grounded meeting-prep plans and emails completed briefs to the owner | `MeetingPrep`, `PrepRequests`, owner email |
| `consumption_refresh.py` | Queries optional Power BI usage models via `telemetry_schema.json` and detects spikes | `Consumption`, `ServiceUsage`, `UsagePillars`, `Spikes` |
| `news_parse.py`, `news_ingest.py`, `news_score.py`, `product_updates.py` | Parses daily briefings & product newsletters and scores account relevance | `NewsBriefings`, `NewsItems` |
| `tech_catalog.py`, `tech_stack.py` | Detects primary, competitor, third-party, and legacy stack components via `product_catalog.json` | `TechStack` |
| `memory_plan.py`, `memory_write.py` | Distills older call/OneNote notes into durable `AccountMemory` facts and archives raw notes | `AccountMemory`, archive JSON |
| `account_context.py`, `brain_answer.py` | Assembles cited Account Brain context and persists `[S#]` / `[W#]` answers | `PrepRequests` |
| `followup_autoclose.py` | Auto-closes open follow-ups at >=95% confidence when the owner fulfilled them | `FollowUps` |
| `impact_data.py`, `impact_write.py` | Compiles weekly KPI evidence against `role_rubric.json` | `Impact` |
| `handoff_pack.py`, `handoff_import.py`, `account_admin.py` | Generates Word handoff briefs + JSON data packs, imports handoffs, and adds/drops accounts | Lists, `Account Handoffs`, Outlook draft |
| `eod_snapshot.py`, `owner_mail.py`, `mail_html.py`, `backup_backend.py` | End-of-day digest, owner-only email sender, HTML sanitizer, and Friday config backup | Owner email, `Command Center Backend` |
| `cc_config.py`, `sp_shim.py`, `dv_shim.py`, `guard.py` | Configuration loader, SharePoint Graph shim, CRM SQL shim, and owner-trust guards | - |
