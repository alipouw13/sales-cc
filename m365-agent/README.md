# Microsoft 365 Copilot Declarative Agent (`m365-agent/`)

This folder packages **Account Command Center** as a native **Microsoft 365 Copilot Declarative Agent** so users can query their accounts, opportunities, milestones, meeting prep, follow-ups, usage trends, and tech stack directly inside **Microsoft 365 Copilot Chat**, **Teams**, and **Outlook** - alongside the App Builder dashboard and Cowork background sync.

## Option A - One-command ZIP package (fastest, no CLI required)

From the repository root, run:

```bash
python setup/build_package.py --site-url "https://your-tenant.sharepoint.com/sites/AccountCommandCenter"
```

This produces `dist/m365-declarative-agent.zip` with concrete values substituted into `manifest.json` and `declarativeAgent.json`.

Upload the zip in **3 clicks**:
1. Open **Microsoft 365 Copilot** (`https://m365.cloud.microsoft/chat`) or **Microsoft Teams**.
2. Go to **Apps > Manage your apps > Upload an app > Upload a custom app** (or upload via **M365 Admin Center > Settings > Integrated apps** for org-wide rollout).
3. Select `dist/m365-declarative-agent.zip`. Open **Account Command Center** in the Copilot right rail!

## Option B - Microsoft 365 Agents Toolkit (VS Code / `atk` CLI)

1. Copy `env/.env.dev.sample` to `env/.env.dev` and set `SHAREPOINT_SITE_URL` to your Command Center SharePoint site URL.
2. Open this folder in VS Code with the **Microsoft 365 Agents Toolkit** extension installed (or use `@microsoft/m365agentstoolkit-cli`).
3. Run **Provision** (`atk provision --env dev`) to register the app, validate the manifest, and extend the agent into Microsoft 365 Copilot.
4. Run **Publish** (`atk publish --env dev`) when ready to submit to your tenant's organizational catalog.
