// The ONE file to edit in the app (or auto-sync from cc_config.json via `python setup/sync_app_config.py`):
// who owns this copy of the Command Center, customer branding labels, optional CRM record links, and schedule hours.
export const APP_TITLE = "Account Command Center";
export const OWNER_NAME = "Your Name"; // as shown in your CRM: team membership is matched on it
export const OWNER_DOMAIN = "example.com"; // your company email domain (excluded from external customer recipients)
export const MANAGER = { name: "Your Manager", email: "manager@example.com" };
export const TIMEZONE = "America/New_York"; // IANA name of the time zone the scheduled task runs in (times are SHOWN in each viewer's own zone)
export const CHECK_HOURS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]; // hours (in TIMEZONE) when the scheduled task runs and picks up button requests
export const RUN_ON_SATURDAY = false; // the default schedule is Sunday to Friday
export const FISCAL_YEAR_START_LABEL = "Jul 1"; // shown next to fiscal-year-to-date counts
export const INDUSTRY_LABEL = "Financial services"; // name of the industry section on the News page
export const NEWS_SEARCH_HINT = "e.g. Snowflake, Cloud"; // example shown in the News search box
export const SHOW_DEMO_SWITCH = true; // set to false to hide the "Customer demo" switch in the sidebar (also hidden automatically when no demo accounts exist)

// Customer-extensible terminology & optional CRM deep-link configuration
export const CRM_LABEL = "CRM"; // e.g. "Dynamics 365", "Salesforce", or "CRM"
export const CRM_BASE_URL = ""; // e.g. "https://your-org.crm.dynamics.com/main.aspx" (leave blank to render record titles without external CRM links)
export const CRM_APP_ID = ""; // optional Dynamics 365 model-driven appid GUID
export const CRM_MILESTONE_ENTITY = ""; // optional custom milestone entity logical name in CRM
export const ACTIVITY_LABEL = "Activities"; // sidebar & dashboard label for synced CRM sales/technical tasks
export const ACCOUNT_ID_LABEL = "Account ID"; // label for ExternalAccountId on accounts and usage views
export const SPECIALIST_LABEL = "Specialist"; // label for account specialist role
export const USAGE_LABEL = "Monthly usage"; // label for monthly usage / consumption / ARR ($K)
export const VENDOR_NAME = "Primary"; // primary portfolio vendor label in the Tech Stack view
