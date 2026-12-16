"""Loads cc_config.json and extensible schema files (CRM, telemetry, catalog, role rubric).
Every backend script imports its settings from here (no hard-coded owner, CRM URL, site or list IDs).
A missing or half-filled settings file stops the script with a plain message instead of a stack trace half-way through a run."""
import copy, json, os, re

_here = os.path.dirname(os.path.abspath(__file__))
_p = os.path.join(_here, "cc_config.json")
if not os.path.exists(_p):
    _p = ".aether/scripts/cc_config.json"
if not os.path.exists(_p):
    raise SystemExit("Settings file not found: .aether/scripts/cc_config.json. Create it from config/cc_config.template.json (docs/SETUP.md).")
CFG_PATH = _p
CFG = json.load(open(_p, encoding="utf-8"))

def find_repo_file(rel_path):
    """Locate a config file whether running from the repo checkout or Cowork workspace."""
    if not rel_path:
        return None
    cands = [
        rel_path,
        os.path.join(_here, rel_path),
        os.path.join(os.path.dirname(os.path.dirname(_here)), rel_path),
        os.path.join("working/account-command-center", rel_path),
        os.path.join("working/se-command-center", rel_path),
    ]
    return next((c for c in cands if os.path.isfile(c)), None)

def load_json_config(rel_path, default=None):
    fp = find_repo_file(rel_path)
    if fp:
        return json.load(open(fp, encoding="utf-8"))
    return copy.deepcopy(default) if default is not None else {}

def _deep_merge(base, override):
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out

def is_blank(v):
    return v in (None, "") or (isinstance(v, str) and v.strip().startswith("<"))

def _need(section, key):
    v = (CFG.get(section) or {}).get(key)
    if is_blank(v):
        raise SystemExit(f"Settings are incomplete: {section}.{key} is not filled in ({CFG_PATH}). Run .aether/scripts/preflight.py for the full list.")
    return v

BRANDING = CFG.get("branding") or {}
APP_TITLE = BRANDING.get("app_title") or "Account Command Center"
CRM_LABEL = BRANDING.get("crm_label") or "CRM"
ACTIVITY_LABEL = BRANDING.get("activity_label") or "Activities"
ACCOUNT_ID_LABEL = BRANDING.get("account_id_label") or "Account ID"
SPECIALIST_LABEL = BRANDING.get("specialist_label") or "Specialist"
USAGE_LABEL = BRANDING.get("usage_label") or "Monthly usage"
VENDOR_NAME = BRANDING.get("vendor_name") or "Primary"

OWNER = CFG.get("owner") or {}
ME, ME_EMAIL = _need("owner", "name"), _need("owner", "email").strip().lower()
_uid = str(OWNER.get("crm_user_id") or OWNER.get("msx_user_id") or "").strip().lower()
ME_ID = _uid if re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", _uid) else ""
OWNER_DOMAIN = ME_EMAIL.split("@")[-1]
TZ_NAME = OWNER.get("timezone") or "America/New_York"
OWNER.setdefault("timezone", TZ_NAME)
MANAGER = OWNER.get("manager_name", "")

# CRM section
CRM_CFG = CFG.get("crm") or {}
CRM_ENABLED = CRM_CFG.get("enabled", True) is not False and not is_blank(CRM_CFG.get("org"))
ORG = "" if not CRM_ENABLED else str(CRM_CFG.get("org") or "").strip()
CRM_URL = "" if is_blank(CRM_CFG.get("url")) else str(CRM_CFG.get("url") or "").rstrip("/")
CRM_APP = "" if is_blank(CRM_CFG.get("app_id")) else str(CRM_CFG.get("app_id") or "").strip()
TEAM_TEMPLATE = str(CRM_CFG.get("milestone_team_template_id") or "").strip()
FY_START = str(CRM_CFG.get("fiscal_year_start") or "2026-07-01").strip()
if is_blank(FY_START) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", FY_START):
    raise SystemExit(f"Settings: crm.fiscal_year_start must look like 2026-07-01 (found {FY_START!r}).")

_default_crm_schema = load_json_config(CRM_CFG.get("schema_file") or "config/crm_schema.json", default={})
CRM_SCHEMA = _deep_merge(_default_crm_schema, CRM_CFG.get("schema_overrides") or {})

SITE, SITE_ID = _need("site", "url").rstrip("/"), _need("site", "id")
DRIVE_ID = CFG["site"].get("documents_drive_id", "")
SUFFIX = CFG["site"].get("list_suffix", "6e94e684")
APP_URL = CFG.get("app_url") or ""
L = CFG.get("lists") or {}
LIST_NAMES = {v: f"{k}-{SUFFIX}" for k, v in L.items() if v}

RULES = CFG.setdefault("account_rules", {})
SHARED_IDS = RULES.get("shared_external_ids") or RULES.get("shared_tpids") or {}
EXCLUDED_IDS = {str(x) for x in (RULES.get("excluded_external_ids") or RULES.get("excluded_tpids") or [])}
MY_BOOK, DEMO_BOOK = RULES.get("my_book", "My book"), RULES.get("demo_book", "Customer demo")
CONSUMPTION = CFG.get("consumption") or {}

def need_crm_user():
    """CRM scripts call this first: stops cleanly if CRM sync is disabled or owner.crm_user_id is not yet populated."""
    if not CRM_ENABLED:
        from aether_tools import set_result
        msg = f"{CRM_LABEL} sync is disabled or crm.org is not configured in cc_config.json."
        set_result({"crm_unavailable": msg, "summary": msg}); raise SystemExit(0)
    if not ME_ID:
        from aether_tools import set_result
        msg = 'owner.crm_user_id is not set in cc_config.json. Run .aether/scripts/preflight.py with {"fill": true}; it looks the id up from your email.'
        set_result({"crm_unavailable": msg, "summary": msg}); raise SystemExit(0)
    return ME_ID

def crm_link(entity, guid):
    if not CRM_URL or not entity or not guid:
        return ""
    app_part = f"appid={CRM_APP}&" if CRM_APP else ""
    return f"{CRM_URL}/main.aspx?{app_part}pagetype=entityrecord&etn={entity}&id={guid}"

def local_now():
    """Now in the owner's time zone (owner.timezone, an IANA name)."""
    import datetime
    from zoneinfo import ZoneInfo
    return datetime.datetime.now(ZoneInfo(TZ_NAME))

def fiscal_years():
    """('FY26', 'FY27') = previous and current fiscal year labels derived from crm.fiscal_year_start."""
    y = int(FY_START[:4]) + (1 if int(FY_START[5:7]) > 1 else 0)
    return f"FY{str(y - 1)[2:]}", f"FY{str(y)[2:]}"
