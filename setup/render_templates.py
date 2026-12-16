"""Fill the prompt and runbook templates from the untouched repo copies in <repo_dir>/backend/
and write the rendered files to working/runbooks/. Never reads and writes the same path in place.
args: {"repo_dir": "working/account-command-center", "timezone_label": "Eastern"}"""
import json, os, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args

A = args() or {}
REPO = A.get("repo_dir") or ("working/account-command-center" if os.path.exists("working/account-command-center") else "working/se-command-center")
CFG_PATH = A.get("config_path") or ".aether/scripts/cc_config.json"
OUT_DIR = A.get("out_dir") or "working/runbooks"

cfg = json.load(open(CFG_PATH, encoding="utf-8"))
owner = cfg["owner"]
crm = cfg.get("crm") or {}
branding = cfg.get("branding") or {}
name = owner["name"].strip()
first = name.split()[0] if name else "Owner"
tz_label = A.get("timezone_label") or owner.get("timezone_label") or owner.get("timezone", "America/New_York")

mgr = (owner.get("manager_name") or "").strip()
mgr_first = mgr.split()[0] if mgr else "Manager"
news_cfg = cfg.get("news") or {}
industry = A.get("industry") or news_cfg.get("industry") or news_cfg.get("industry_label") or "Financial services and insurance"
crm_url = str(crm.get("url") or "").rstrip("/")
crm_app = str(crm.get("app_id") or "").strip()
crm_opp_url_tpl = f"{crm_url}/main.aspx?{'appid=' + crm_app + '&' if crm_app else ''}pagetype=entityrecord&etn=opportunity&id=<CrmGuid>" if crm_url and not crm_url.startswith("<") else "<CRM opportunity link>"

TOKENS = {
    "{{APP_TITLE}}": branding.get("app_title") or "Account Command Center",
    "{{CRM_LABEL}}": branding.get("crm_label") or "CRM",
    "{{CRM_ORG}}": crm.get("org") or "Dynamics 365 Sales",
    "{{CRM_URL}}": crm_url,
    "{{CRM_OPP_LINK_TEMPLATE}}": crm_opp_url_tpl,
    "{{ACTIVITY_LABEL}}": branding.get("activity_label") or "Activities",
    "{{ACCOUNT_ID_LABEL}}": branding.get("account_id_label") or "Account ID",
    "{{SPECIALIST_LABEL}}": branding.get("specialist_label") or "Specialist",
    "{{USAGE_LABEL}}": branding.get("usage_label") or "Monthly usage",
    "{{VENDOR_NAME}}": branding.get("vendor_name") or "our company",
    "{{OWNER_NAME}}": name,
    "{{OWNER_FIRST}}": first,
    "{{OWNER_EMAIL}}": owner["email"],
    "{{OWNER_CRM_USER_ID}}": owner.get("crm_user_id") or "",
    "{{MANAGER_NAME}}": mgr,
    "{{MANAGER_FIRST}}": mgr_first,
    "{{SITE_URL}}": cfg["site"]["url"],
    "{{SITE_ID}}": cfg["site"]["id"],
    "{{APP_URL}}": cfg.get("app_url", ""),
    "{{FY_START}}": crm.get("fiscal_year_start") or "2026-07-01",
    "{{TIMEZONE_NAME}}": tz_label,
    "{{INDUSTRY}}": industry,
}

FILES = [
    (f"{REPO}/backend/runbooks/PREP_RUNBOOK.md", f"{OUT_DIR}/PREP_RUNBOOK.md"),
    (f"{REPO}/backend/runbooks/REPLY_RUNBOOK.md", f"{OUT_DIR}/REPLY_RUNBOOK.md"),
    (f"{REPO}/backend/runbooks/MEMORY_RUNBOOK.md", f"{OUT_DIR}/MEMORY_RUNBOOK.md"),
    (f"{REPO}/backend/runbooks/BRAIN_RUNBOOK.md", f"{OUT_DIR}/BRAIN_RUNBOOK.md"),
    (f"{REPO}/backend/prompts/scheduled_task.md", f"{OUT_DIR}/scheduled_task.md"),
    (f"{REPO}/backend/prompts/triggers.md", f"{OUT_DIR}/triggers.md"),
    (f"{REPO}/backend/prompts/news_briefing.md", f"{OUT_DIR}/news_briefing.md"),
]

os.makedirs(OUT_DIR, exist_ok=True)
written = {}
for src, dst in FILES:
    if os.path.abspath(src) == os.path.abspath(dst):
        raise RuntimeError(f"Refusing to read and write the same path in place: {src}")
    with open(src, "r", encoding="utf-8") as f:
        txt = f.read()
    if len(txt.strip()) < 200:
        raise RuntimeError(f"Source template {src} is unexpectedly empty ({len(txt)} bytes)")
    for k, v in TOKENS.items():
        txt = txt.replace(k, str(v))
    with open(dst, "w", encoding="utf-8") as f:
        f.write(txt)
    written[os.path.basename(dst)] = len(txt)

set_result({"rendered_bytes": written, "out_dir": OUT_DIR})
