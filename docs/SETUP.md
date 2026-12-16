# Setup Guide - Deploying Account Command Center in Microsoft 365 Copilot

Each user (or account team pod) runs an isolated instance backed by a private SharePoint site, an M365 Copilot Declarative Agent, an App Builder web app, and a scheduled Cowork task.

---

## Prerequisites

| Requirement | Purpose | Required? |
|---|---|---|
| **Microsoft 365 Copilot** | Hosts the Declarative Agent in Copilot Chat, Teams, and Outlook | Yes |
| **Copilot Cowork + App Builder** | Provisions the React app and runs scheduled background syncs | Required for full dashboard + scheduled automation |
| **Private SharePoint site** | Stores the 29 Command Center lists and backend config/runbooks | Yes (create in Step 1) |
| **CRM read access** (Dynamics 365 Sales by default, or SQL-backed CRM) | Syncs accounts, opportunities, activities, stakeholders, and optional milestones | Optional - calendar, prep, notes, memory, and news work without CRM |
| **Power BI semantic model access** | Populates monthly usage trends, service breakdowns, and spike alerts | Optional - disabled cleanly when `consumption` models are left blank |
| **OneNote & Microsoft To Do** | Syncs account notebook pages and tasks | Optional |

---

## Step 1 - Create a private SharePoint site (2 min)
Create a **private** SharePoint site (for example, `https://<tenant>.sharepoint.com/sites/<alias>-command-center`) and keep membership restricted to yourself. Copy the site URL.

---

## Step 2 - Configure & build M365 packages (3 min)
If you have Python 3.10+ locally, run the interactive configuration helper from the repository root:

```bash
python setup/configure.py --apply-app
```

Or pass flags non-interactively:

```bash
python setup/configure.py --non-interactive \
  --owner-name "Jordan Taylor" \
  --owner-email "jordan@contoso.com" \
  --site-url "https://contoso.sharepoint.com/sites/jordan-command-center" \
  --crm-label "Dynamics 365" \
  --crm-url "https://contoso.crm.dynamics.com" \
  --apply-app
```

This generates:
1. `my_setup.json` (gitignored) with your settings.
2. `dist/m365-declarative-agent.zip` - ready to upload directly into Microsoft 365 Copilot.
3. `dist/account-command-center-cowork.zip` - clean zip bundle ready to attach to Copilot Cowork.

*(No local Python? No problem - skip straight to Step 4 and attach the repository zip directly to Copilot Cowork.)*

---

## Step 3 - Install the M365 Copilot Declarative Agent (2 min)
1. Open **Microsoft 365 Copilot** (`https://m365.cloud.microsoft/chat`) or **Microsoft Teams**.
2. Go to **Apps > Manage your apps > Upload an app > Upload a custom app** (or deploy via **Microsoft 365 Agents Toolkit** in `m365-agent/`).
3. Select `dist/m365-declarative-agent.zip`.
4. Open **Account Command Center** from the Copilot agent list to ask grounded questions across your SharePoint lists, emails, Teams chats, and meetings.

---

## Step 4 - Bootstrap the App Builder UI & Cowork Automations (~30 min, hands-off)
1. Start a new **Copilot Cowork** task named `Account Command Center` and attach `dist/account-command-center-cowork.zip` (or a zip of this repo).
2. Open **[setup/bootstrap_prompt.md](../setup/bootstrap_prompt.md)**, fill in the short settings block at the top, and paste the prompt into Cowork.
3. Cowork will automatically:
   - Install the backend scripts and `config/*.json` schemas into `.aether/scripts/`.
   - Create `cc_config.json` and run `preflight.py` (resolving your SharePoint site ID and CRM user ID).
   - Provision all 29 SharePoint lists, columns, and 5,000-row indexes (`provision_lists.py`).
   - Scaffold and publish your **App Builder** React dashboard (`app/src/`).
   - Optionally load the fictional customer-safe demo dataset (`seed_demo.py`).
   - Render the runbooks and schedule prompts (`render_templates.py`), register the hourly Cowork schedule, and run your first sync.
4. Approve the one-time Microsoft 365 permission prompts (SharePoint lists, Outlook mail/calendar, drafts, CRM read).

---

## Step 5 - Verify everything is green
- Ask Cowork: *"Run `preflight.py` and show me the status table."*
- Open your published App Builder app:
  - **Dashboard** shows open opportunities, activities, due-today items, and next-day meeting prep.
  - **Accounts > Ask Account Brain** answers grounded questions with `[S#]` and `[W#]` citations.
  - **App health** shows green status across SharePoint, CRM SQL, and scheduled syncs.

---

## Customizing for your CRM, Power BI, or Product Portfolio
See **[EXTENSIBILITY.md](./EXTENSIBILITY.md)** to connect custom Dynamics 365 entities, alternative CRMs, Power BI usage models, or your own product catalog.

## Troubleshooting
| Symptom | Resolution |
|---|---|
| `Settings are incomplete` | Run `preflight.py` in Cowork - it identifies the exact missing field in `cc_config.json`. |
| `CRM could not be read` | Confirm your account can sign in to your CRM and that `crm.org` matches the Business-Data SQL connection name (or leave `crm.url` blank to run without CRM). |
| `Couldn't load data from SharePoint` | Wait 1 minute if a large sync is running, or re-run `provision_lists.py` to ensure all filter columns are indexed. |
| Usage charts are empty | Usage charts require configuring `consumption.primary_model` in `cc_config.json` + `config/telemetry_schema.json` (optional). |
