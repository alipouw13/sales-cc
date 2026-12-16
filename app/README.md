# App source (M365 Copilot App Builder overlay)

`app/src/` holds the custom pages, components, and data hooks applied on top of a freshly scaffolded **M365 Copilot App Builder** React app (see `setup/bootstrap_prompt.md`, step 4). Every `@/…` import not present in this folder comes from the standard App Builder template.

* `src/data/owner.ts` - **single frontend configuration file**: app title, owner name & domain, manager, schedule timezone/hours, optional CRM deep-link settings (`CRM_LABEL`, `CRM_BASE_URL`, `CRM_APP_ID`, `CRM_MILESTONE_ENTITY`), and customizable terminology (`ACTIVITY_LABEL`, `ACCOUNT_ID_LABEL`, `SPECIALIST_LABEL`, `USAGE_LABEL`, `VENDOR_NAME`). Run `python setup/sync_app_config.py --config my_setup.json` to populate this automatically.
* `src/data/crm.ts` & `src/components/crm-link.tsx` - builds validated deep links to CRM records when `CRM_BASE_URL` is configured, and gracefully renders plain text when omitted.
* `src/data/schedule.ts` - computes the next scheduled Cowork check and formats every timestamp in the viewer's local timezone.
* `src/lib/query-client.ts` - replaces the template query client with HTTP 429 backoff + jitter and live SharePoint connector telemetry.
* `src/components/architecture.tsx` & `src/data/tech-detector.ts` - the **Accounts > Tech stack** flow diagram and automated component detector from calls, OneNote pages, opportunities, and milestones.
* `src/components/news-email.tsx`, `src/components/news-actions.tsx`, and `src/components/app-background.tsx` - News outreach drafts, one-click **Add as follow-up** / **Use in prep** / **Not relevant** actions, and theme background selector.
* `src/components/memory.tsx` and `src/components/account-brain.tsx` - **Accounts > Memory** and **Ask Account Brain** grounded Q&A (`[S#]` SharePoint citations + `[W#]` Microsoft 365 Work IQ citations, freshness/confidence badges, and conversation history).
* `src/routes.tsx` - pages: Dashboard, Calendar, News, Accounts, Usage, Activities, Follow-ups, Email replies, Weekly impact, Suggestions, and App health (`src/pages/health.tsx`).
* App Builder generates typed SharePoint data clients in `generated/` (for example `Accounts_6e94e684Service`, `Activities_6e94e684Service`, `ServiceUsage_6e94e684Service`) directly from the list names and column definitions in `config/lists_schema.json`.
* Lists can grow past SharePoint's 5,000-row view threshold; always filter on indexed columns (`AccountRef`, `OpportunityRef`, `MonthKey`, `ItemKey`) and query one account or one month at a time.
