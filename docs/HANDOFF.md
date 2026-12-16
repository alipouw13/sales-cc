# Account Handoffs (Giving or Taking Over Accounts)

Three common transitions - handing one account to a colleague, receiving an account, or transitioning an entire book - are supported end to end without automated CRM ownership writes.

## 1. Handing an account to a colleague
1. In the app, open **Accounts**, select the account, and click **Hand off account**. Enter the colleague's name, work email (same company domain), and an optional transition note.
2. At the next scheduled check, `handoff_pack.py`:
   - Generates a formatted **Word brief (`.docx`)** covering open opportunities (with CRM links when configured), milestones, stakeholders and buying roles, open follow-ups and activities, recent call takeaways, usage trends and spikes, pending suggestions, and a CRM transition checklist.
   - Generates a portable **JSON data pack** that the new owner can import into their own Command Center (stakeholders, influence relationships, up to 60 call notes, and open follow-ups with research).
   - Saves both files to **Account Handoffs** on your SharePoint site and creates an **Outlook Draft** to the new owner with both attachments. Nothing is sent automatically.
   - Marks the account **Handed off** so future syncs, meeting prep, suggestions, and digests skip it while preserving historical context in your app.
3. Complete the CRM team transition manually (add the new owner to deal/milestone teams, reassign or close open tasks).

Clicking **Take back** on a handed-off account returns it to your active book on the next sync.

## 2. Receiving an account (`handoff_import.py`)
1. Save the `Handoff pack - <Account>.json` attachment from the handoff email and attach it to your Copilot Cowork task.
2. Ask Copilot: *"Run `handoff_import.py` on the attached handoff pack in preview mode and show me what will be imported."*
3. Review the preview, then ask Copilot: *"Apply the handoff import (`{\"dry\": false}`)."*
   - Creates or matches the account in your book, merges stakeholders without overwriting your existing edits, imports call notes tagged `Handoff from <colleague>`, and imports open follow-ups idempotently.
4. Once you are added to the CRM deal team, your next sync automatically pulls live opportunities, milestones, and activities.

## 3. Dropping an account with no successor
Ask Copilot: *"Drop the account `<Account Name>`"* (`account_admin.py`). It marks the account handed off (`No one (account dropped)`) so CRM syncs do not re-add it.

## 4. Fiscal-year rollover checklist
- Update `crm.fiscal_year_start` in `cc_config.json` (and run `python setup/sync_app_config.py` if updating `FISCAL_YEAR_START_LABEL`).
- Hand off or drop accounts leaving your book; import data packs for incoming accounts.
- Review `account_rules` (shared account IDs and customer email domains) in `cc_config.json`.
- Run `preflight.py` in Cowork.
