"""Readiness check for a new or existing install. Read-only: it changes nothing and sends nothing.
args: {} (optional {"fill": true} writes owner.crm_user_id and site.id into cc_config.json when it can work them out and
they are still blank; nothing else is ever written).
Reports, per dependency, ok / warn / fail with the exact fix, so setup problems show up before the first sync:
settings, optional CRM read access (and your CRM user id), the SharePoint site and its lists, mail and calendar reads,
optional Power BI usage models, Python modules, instant buttons, and the schedule."""
import json, os, re, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args

A = args() or {}
CFG_PATH = ".aether/scripts/cc_config.json"
checks = []
def add(name, status, detail, fix=""):
    checks.append({"check": name, "status": status, "detail": str(detail)[:400], **({"fix": fix} if fix and status != "ok" else {})})
def blank(v): return v in (None, "", [], {}) or (isinstance(v, str) and v.strip().startswith("<"))

if not os.path.exists(CFG_PATH):
    add("settings", "fail", f"{CFG_PATH} not found", "Create it from config/cc_config.template.json (docs/SETUP.md step 3).")
    set_result({"ready": False, "checks": checks}); raise SystemExit(0)
try:
    cfg = json.load(open(CFG_PATH, encoding="utf-8"))
except Exception as e:
    add("settings", "fail", f"cc_config.json is not valid JSON: {e}", "Fix the file or re-create it from the template.")
    set_result({"ready": False, "checks": checks}); raise SystemExit(0)

crm_cfg = cfg.get("crm") or {}
crm_enabled = crm_cfg.get("enabled", True) is not False and not blank(crm_cfg.get("org"))
crm_label = ((cfg.get("branding") or {}).get("crm_label")) or "CRM"

# ---- 1. settings
REQ = [("owner", "name"), ("owner", "email"), ("owner", "timezone"), ("site", "url")]
missing = [f"{s}.{k}" for s, k in REQ if blank((cfg.get(s) or {}).get(k))]
if blank(crm_cfg.get("fiscal_year_start")):
    missing.append("crm.fiscal_year_start")
later = [f"{s}.{k}" for s, k in [("site", "id"), ("site", "documents_drive_id")] if blank((cfg.get(s) or {}).get(k))]
if crm_enabled and blank((cfg.get("owner") or {}).get("crm_user_id")):
    later.append("owner.crm_user_id")
if blank(cfg.get("app_url")): later.append("app_url")
try:
    from zoneinfo import ZoneInfo
    ZoneInfo((cfg.get("owner") or {}).get("timezone") or "x")
except Exception:
    missing.append("owner.timezone (not an IANA name such as America/New_York)")
add("settings", "fail" if missing else ("warn" if later else "ok"),
    ("Missing: " + ", ".join(missing)) if missing else (("Still to fill: " + ", ".join(later)) if later else "all required values present"),
    "Fill these in cc_config.json; crm_user_id and site.id can be filled by this script with {\"fill\": true}.")
owner, site = cfg.get("owner") or {}, cfg.get("site") or {}
email = (owner.get("email") or "").strip().lower()

# ---- 2. CRM read access + your CRM user id (optional when crm.enabled is false or crm.org is blank)
if not crm_enabled:
    add("crm_read", "warn", f"{crm_label} sync is not configured (crm.org is blank or crm.enabled is false)",
        "Optional: set crm.org and crm.url in cc_config.json to sync accounts, opportunities, activities and contacts from Dynamics 365 Sales or your CRM.")
elif email and "@" in email and not blank(owner.get("email")):
    try:
        from dv_shim import sql
        rows = sql("SELECT TOP 3 systemuserid, fullname FROM systemuser WHERE internalemailaddress = '" + email.replace("'", "''") + "'")
        if not rows:
            add("crm_read", "fail", f"{crm_label} answered, but no systemuser has the email {email}", f"Check owner.email matches your {crm_label} sign-in.")
        else:
            uid = str(rows[0].get("systemuserid") or "").lower()
            have = str(owner.get("crm_user_id") or "").lower()
            if not have:
                if A.get("fill"):
                    cfg["owner"]["crm_user_id"] = uid; json.dump(cfg, open(CFG_PATH, "w", encoding="utf-8"), indent=2)
                    add("crm_read", "ok", f"{crm_label} reads work; your user id {uid} was written to cc_config.json")
                else:
                    add("crm_read", "warn", f"{crm_label} reads work; your user id is {uid}", "Put it in owner.crm_user_id (or re-run with {\"fill\": true}).")
            elif have != uid:
                add("crm_read", "fail", f"owner.crm_user_id ({have}) does not match {email} ({uid})", "Correct owner.crm_user_id: every CRM sync filters on it.")
            else:
                add("crm_read", "ok", f"{crm_label} reads work and owner.crm_user_id matches {rows[0].get('fullname')}")
            nm = (rows[0].get("fullname") or "").strip()
            if nm and not blank(owner.get("name")) and nm.lower() != str(owner.get("name")).strip().lower():
                add("owner_name", "warn", f"owner.name is {owner.get('name')!r} but {crm_label} shows {nm!r}",
                    f"Use the {crm_label} spelling in owner.name and in the app's src/data/owner.ts: team membership is matched on it.")
    except Exception as e:
        add("crm_read", "fail", f"{crm_label} could not be read: {str(e)[:250]}",
            f"Check you can open {crm_label} in the browser and that crm.org in cc_config.json matches your environment display name.")
else:
    add("crm_read", "fail", "owner.email is not filled in", "Fill owner.email first.")

# ---- 3. SharePoint site and lists (Graph only, so the SQL allowance is kept for CRM)
def graph(path, params=None):
    p = tools.graph.QueryGraph(path=path, query_params=params or {}, description="Checking the Command Center site").payload
    if isinstance(p, dict) and "value" not in p and p.get("file_path"):
        fp = p["file_path"]
        if not os.path.exists(fp) and os.path.exists(os.path.join("/mnt/workspace", fp)): fp = os.path.join("/mnt/workspace", fp)
        p = json.load(open(fp))
    return p
site_id = "" if blank(site.get("id")) else site["id"]
if not blank(site.get("url")):
    try:
        u = site["url"].rstrip("/")
        g = tools.sharepoint_onedrive_deferred.GetSite(hostname=u.split("/")[2], site_path="/".join(u.split("/")[3:])).payload
        gid = (g.get("id") if isinstance(g, dict) else "") or ""
        short = ",".join(gid.split(",")[:2]) if gid.count(",") >= 1 else gid
        if not gid:
            add("site", "fail", f"The site {u} could not be opened: {str(g)[:200]}", "Check the URL and that you are an owner of the site.")
        else:
            if not site_id and A.get("fill"):
                cfg["site"]["id"] = short; json.dump(cfg, open(CFG_PATH, "w"), indent=2)
            elif site_id and site_id != short:
                add("site_id", "fail", f"site.id ({site_id}) does not belong to {u} ({short})", "Re-run setup/provision_lists.py; it rewrites site.id and the list IDs.")
            site_id = site_id or short
            add("site", "ok", f"Site found: {g.get('displayName')}")
            names = {}
            nxt, params = f"/sites/{short}/lists", {"$select": "id,displayName", "$top": "200"}
            for _ in range(5):
                lp = graph(nxt, params)
                for x in (lp.get("value") or []): names[x.get("displayName")] = x.get("id")
                link = lp.get("@odata.nextLink") if isinstance(lp, dict) else None
                if not link: break
                from urllib.parse import urlparse, parse_qsl
                pu = urlparse(link); nxt = pu.path.split("/v1.0", 1)[-1]; params = dict(parse_qsl(pu.query))
            suffix = site.get("list_suffix", "6e94e684")
            want = [k for k in (cfg.get("lists") or {})]
            schema_keys = []
            for sp_ in ("working/account-command-center/config/lists_schema.json", "working/se-command-center/config/lists_schema.json", "config/lists_schema.json"):
                if os.path.exists(sp_):
                    schema_keys = [l["key"] for l in json.load(open(sp_))["lists"]]; break
            keys = schema_keys or want
            not_on_site = [k for k in keys if f"{k}-{suffix}" not in names]
            wrong_id = [k for k in want if not blank(cfg["lists"].get(k)) and names.get(f"{k}-{suffix}") and names[f"{k}-{suffix}"] != cfg["lists"][k]]
            not_in_cfg = [k for k in keys if blank((cfg.get("lists") or {}).get(k))]
            if not_on_site or wrong_id or not_in_cfg:
                add("lists", "fail", f"missing on the site: {not_on_site or 'none'}; ID in settings does not match the site: {wrong_id or 'none'}; not in settings: {not_in_cfg or 'none'}",
                    "Run setup/provision_lists.py with your site URL: it creates what is missing and rewrites the IDs (existing lists are never changed).")
            else:
                add("lists", "ok", f"all {len(keys)} lists exist and their IDs match the settings")
    except Exception as e:
        add("site", "fail", f"SharePoint could not be read: {str(e)[:250]}", "Check the site URL; if SharePoint is busy, try again in a few minutes.")
else:
    add("site", "fail", "site.url is not filled in", "Create a private SharePoint site and put its URL in site.url.")

# ---- 4. mail and calendar reads (Graph; read-only)
for name, path, params, fix in [
        ("mail_read", "/me/messages", {"$top": "1", "$select": "id"}, "The automations need to read your mailbox for call recaps, reply drafts and the news tab."),
        ("calendar_read", "/me/calendarView", {"startDateTime": "2026-01-01T00:00:00Z", "endDateTime": "2026-01-02T00:00:00Z", "$top": "1", "$select": "id"}, "The calendar page and prep briefs need your calendar.")]:
    try:
        p = graph(path, params)
        if isinstance(p, dict) and "value" in p: add(name, "ok", "readable")
        else: add(name, "warn", f"unexpected answer: {str(p)[:150]}", fix)
    except Exception as e:
        add(name, "warn", str(e)[:200], fix)

# ---- 5. Power BI usage/consumption models (optional: without them the Consumption page stays empty or manual)
cons = cfg.get("consumption") or {}
models = [(k, cons.get(k)) for k in ("monthly_model", "services_model", "fallback_model") if cons.get(k) and not blank(cons.get(k))]
found, notfound = [], []
for key, name in models:
    try:
        p = tools.pbi_fabricaihub.DiscoverArtifacts(searchQuery=name, artifactTypes=["SemanticModel"], maxResults=20).payload
        arts = (p or {}).get("artifacts") or []
        hit = next((a for a in arts if (a.get("Name") or "").strip().lower() == name.strip().lower()), None)
        (found if hit else notfound).append(name)
    except Exception as e:
        notfound.append(f"{name} ({str(e)[:80]})")
if not models: add("power_bi", "ok", "no Power BI usage models configured (optional - manual or CSV-seeded usage still works)")
elif notfound: add("power_bi", "warn", f"found: {found or 'none'}; not found: {notfound}", "Verify read access to the configured Power BI semantic models in cc_config.json.")
else: add("power_bi", "ok", f"all {len(found)} configured Power BI models are visible to you")

# ---- 5b. Python modules two features need
miss = []
for mod, what in (("docx", "the Word handoff brief (handoff_pack.py)"), ("bs4", "the News tab import (news_ingest.py)")):
    try: __import__(mod)
    except Exception: miss.append(f"{mod} – {what}")
add("python_modules", "warn" if miss else "ok", ("missing: " + "; ".join(miss)) if miss else "docx and bs4 available",
    "Those features will fail until the module is available in this task's Python; everything else works.")

# ---- 6. optional capabilities (informational)
try:
    lc = tools.powerplatform.ListConnections(connector_id="shared_sharepointonline").payload
    usable = any(c.get("usable") for c in (lc.get("connections") or []))
    add("instant_buttons", "ok" if usable else "warn",
        "a usable SharePoint connection exists: button triggers can fire instantly" if usable else "no usable SharePoint connector in your plugins",
        "Nothing to fix: button requests are answered by the scheduled quick checks instead of instantly. Skip the button triggers in setup.")
except Exception as e:
    add("instant_buttons", "warn", f"could not check: {str(e)[:120]}", "Button requests are answered by the scheduled quick checks.")
try:
    from dv_shim import DV
    w = bool(getattr(DV, "can_write", False))
    add("crm_write", "ok" if w else "warn", f"{crm_label} write tool available" if w else f"no {crm_label} write tool enabled (human-in-the-loop mode)",
        f"Nothing to fix: approved changes are listed for you with the text to paste and an Open in {crm_label} link, and confirmed at the next sync.")
except Exception as e:
    add("crm_write", "warn", str(e)[:150])
try:
    r = tools.host.GetScheduledPrompts().payload
    mine = [t for t in (r.get("scheduled_tasks") or []) if t.get("this_task")]
    if mine:
        sch = ((mine[0].get("recurrence") or {}).get("schedule") or {})
        add("schedule", "ok" if mine[0].get("state") == "active" else "warn", f"{mine[0].get('name')}: {mine[0].get('state')}, hours {sch.get('hours')}, days {len(sch.get('weekDays') or [])}/week",
            "Switch the scheduled task on in Cowork.")
    else:
        add("schedule", "warn", "this task has no scheduled task yet", "Create it from backend/prompts/scheduled_task.md (setup step 7).")
except Exception as e:
    add("schedule", "warn", f"could not read the schedule: {str(e)[:120]}")

fails = [c["check"] for c in checks if c["status"] == "fail"]
set_result({"ready": not fails, "blocking": fails, "warnings": [c["check"] for c in checks if c["status"] == "warn"], "checks": checks,
            "crm_mode": f"apply-in-{crm_label} (you make approved changes in {crm_label}; the app confirms them)" if not any(c["check"] == "crm_write" and c["status"] == "ok" for c in checks) else "direct write"})
