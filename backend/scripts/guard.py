"""Trust checks shared by the scripts. The lists are the app's database, so anything another person could add or edit
there is treated as untrusted until it is shown to come from the owner."""
import re
from aether_tools import tools
from cc_config import ME_EMAIL, DEMO_BOOK

GUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")

def is_guid(v): return bool(v) and bool(GUID_RE.match(str(v).strip()))
def is_email(v): return bool(v) and len(str(v)) <= 254 and bool(EMAIL_RE.match(str(v).strip()))

def num(v):
    """SharePoint hands IDs back as 12, 12.0 or "12": compare them as ints."""
    try: return int(float(v))
    except Exception: return None

def created_by_owner(row):
    """True when the row was created by the owner. Rows read without author details (SQL read path) are accepted;
    the default Graph read path always carries them."""
    a = row.get("_author")
    return a is None or a == ME_EMAIL

def touched_only_by_owner(row):
    """True when the owner both created and last changed the row (approvals, close/attach/join requests)."""
    a, e = row.get("_author"), row.get("_editor")
    # an empty editor means SharePoint itself (system or app account) touched the row last, not another person
    return (a is None or a == ME_EMAIL) and (e in (None, "") or e == ME_EMAIL)

def who(row):
    return f"created by {row.get('_author') or 'unknown'}, last changed by {row.get('_editor') or 'unknown'}"

def demo_account_ids(accounts):
    """Item IDs (ints) of demo accounts; demo rows are never synced or written to CRM."""
    return {num(a.get("_id") if a.get("_id") is not None else a.get("id")) for a in accounts if (a.get("Book") or "") == DEMO_BOOK}

_me = {}
def signed_in_email():
    """The mailbox this session is signed in to (lower-case), or "" when it cannot be read."""
    if "v" not in _me:
        try:
            p = tools.me_profile.GetMyDetails().payload
            _me["v"] = ((p.get("mail") or p.get("userPrincipalName") or "") if isinstance(p, dict) else "").strip().lower()
        except Exception:
            _me["v"] = ""
    return _me["v"]

def owner_mailbox_problem():
    """None when the settings' owner.email is the signed-in mailbox; otherwise the reason not to send."""
    me = signed_in_email()
    if not me: return "could not confirm which mailbox this session is signed in to"
    if me != ME_EMAIL: return f"owner.email in the settings ({ME_EMAIL}) is not the signed-in mailbox ({me})"
    return None
