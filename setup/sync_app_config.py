#!/usr/bin/env python3
"""Sync customer branding, CRM links, owner settings, and schedule from a cc_config JSON
file into app/src/data/owner.ts so the App Builder UI matches the backend configuration.

Usage:
  python setup/sync_app_config.py --config my_setup.json
  python setup/sync_app_config.py --reset   # restore neutral public defaults in owner.ts
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OWNER_TS = ROOT / "app" / "src" / "data" / "owner.ts"
TEMPLATE_CFG = ROOT / "config" / "cc_config.template.json"
CRM_SCHEMA = ROOT / "config" / "crm_schema.json"


def _clean_placeholder(val: object, fallback: str = "") -> str:
    s = str(val or "").strip()
    if not s or (s.startswith("<") and s.endswith(">")):
        return fallback
    return s


def _fy_label(iso_date: str) -> str:
    s = _clean_placeholder(iso_date, "2026-07-01")
    try:
        dt = datetime.strptime(s[:10], "%Y-%m-%d")
        return dt.strftime("%b ") + str(dt.day)
    except ValueError:
        return "Jul 1"


def render_owner_ts(cfg: dict, crm_schema: dict) -> str:
    branding = cfg.get("branding") or {}
    owner = cfg.get("owner") or {}
    crm = cfg.get("crm") or {}
    sched = cfg.get("schedule") or {}
    news = cfg.get("news") or {}

    owner_name = _clean_placeholder(owner.get("name"), "Your Name")
    owner_email = _clean_placeholder(owner.get("email"), "you@example.com")
    owner_domain = owner_email.split("@", 1)[1] if "@" in owner_email else "example.com"
    mgr_name = _clean_placeholder(owner.get("manager_name"), "Your Manager")
    mgr_email = _clean_placeholder(owner.get("manager_email"), "manager@example.com")
    tz = _clean_placeholder(owner.get("timezone"), "America/New_York")

    hours = sched.get("hours") or [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
    run_sat = bool(sched.get("run_on_saturday", False))
    fy_label = _fy_label(str(crm.get("fiscal_year_start") or "2026-07-01"))
    industry = _clean_placeholder(news.get("industry_label") or news.get("industry"), "Financial services")
    search_hint = _clean_placeholder(news.get("search_hint"), "e.g. Snowflake, Cloud")
    show_demo = bool(branding.get("show_demo_switch", True))

    app_title = _clean_placeholder(branding.get("app_title"), "Account Command Center")
    crm_label = _clean_placeholder(branding.get("crm_label"), "CRM")
    crm_raw_url = _clean_placeholder(crm.get("url"), "").rstrip("/")
    crm_base_url = f"{crm_raw_url}/main.aspx" if crm_raw_url and not crm_raw_url.endswith("main.aspx") else crm_raw_url
    crm_app_id = _clean_placeholder(crm.get("app_id"), "")

    ms_cfg = (crm_schema.get("entities") or {}).get("milestone") or {}
    ms_entity = _clean_placeholder(crm.get("milestone_entity") or (ms_cfg.get("logical_name") if ms_cfg.get("enabled") else ""), "")

    activity_label = _clean_placeholder(branding.get("activity_label"), "Activities")
    account_id_label = _clean_placeholder(branding.get("account_id_label"), "Account ID")
    specialist_label = _clean_placeholder(branding.get("specialist_label"), "Specialist")
    usage_label = _clean_placeholder(branding.get("usage_label"), "Monthly usage")
    vendor_name = _clean_placeholder(branding.get("vendor_name"), "Primary")
    if vendor_name.lower() == "our company":
        vendor_name = "Primary"

    j = json.dumps
    return f"""// The ONE file to edit in the app (or auto-sync from cc_config.json via `python setup/sync_app_config.py`):
// who owns this copy of the Command Center, customer branding labels, optional CRM record links, and schedule hours.
export const APP_TITLE = {j(app_title)};
export const OWNER_NAME = {j(owner_name)}; // as shown in your CRM: team membership is matched on it
export const OWNER_DOMAIN = {j(owner_domain)}; // your company email domain (excluded from external customer recipients)
export const MANAGER = {{ name: {j(mgr_name)}, email: {j(mgr_email)} }};
export const TIMEZONE = {j(tz)}; // IANA name of the time zone the scheduled task runs in (times are SHOWN in each viewer's own zone)
export const CHECK_HOURS = {j(hours)}; // hours (in TIMEZONE) when the scheduled task runs and picks up button requests
export const RUN_ON_SATURDAY = {j(run_sat)}; // the default schedule is Sunday to Friday
export const FISCAL_YEAR_START_LABEL = {j(fy_label)}; // shown next to fiscal-year-to-date counts
export const INDUSTRY_LABEL = {j(industry)}; // name of the industry section on the News page
export const NEWS_SEARCH_HINT = {j(search_hint)}; // example shown in the News search box
export const SHOW_DEMO_SWITCH = {j(show_demo)}; // set to false to hide the "Customer demo" switch in the sidebar (also hidden automatically when no demo accounts exist)

// Customer-extensible terminology & optional CRM deep-link configuration
export const CRM_LABEL = {j(crm_label)}; // e.g. "Dynamics 365", "Salesforce", or "CRM"
export const CRM_BASE_URL = {j(crm_base_url)}; // e.g. "https://your-org.crm.dynamics.com/main.aspx" (leave blank to render record titles without external CRM links)
export const CRM_APP_ID = {j(crm_app_id)}; // optional Dynamics 365 model-driven appid GUID
export const CRM_MILESTONE_ENTITY = {j(ms_entity)}; // optional custom milestone entity logical name in CRM
export const ACTIVITY_LABEL = {j(activity_label)}; // sidebar & dashboard label for synced CRM sales/technical tasks
export const ACCOUNT_ID_LABEL = {j(account_id_label)}; // label for ExternalAccountId on accounts and usage views
export const SPECIALIST_LABEL = {j(specialist_label)}; // label for account specialist role
export const USAGE_LABEL = {j(usage_label)}; // label for monthly usage / consumption / ARR ($K)
export const VENDOR_NAME = {j(vendor_name)}; // primary portfolio vendor label in the Tech Stack view
"""


def main() -> int:
    ap = argparse.ArgumentParser(description="Sync cc_config JSON settings into app/src/data/owner.ts")
    ap.add_argument("--config", type=Path, help="Path to customer cc_config.json or my_setup.json")
    ap.add_argument("--crm-schema", type=Path, default=CRM_SCHEMA, help="Path to crm_schema.json")
    ap.add_argument("--out", type=Path, default=OWNER_TS, help="Target owner.ts path")
    ap.add_argument("--reset", action="store_true", help="Reset owner.ts using config/cc_config.template.json defaults")
    args = ap.parse_args()

    cfg_path = TEMPLATE_CFG if args.reset or not args.config else args.config
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    crm_schema = json.loads(args.crm_schema.read_text(encoding="utf-8")) if args.crm_schema.exists() else {}

    rendered = render_owner_ts(cfg, crm_schema)
    args.out.write_text(rendered, encoding="utf-8")
    print(f"Synced {args.out.relative_to(ROOT)} from {cfg_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
