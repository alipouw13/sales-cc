"""Calendar refresh: the owner's Outlook calendar (3 days back to 14 days ahead) -> Calendar-6e94e684.
Upserts on MeetingKey (iCalUId|local date); events that disappear, are cancelled or declined get IsCancelled = Yes.
Private/confidential events are stored as 'Private appointment' with no attendees. Never touches mail or CRM."""
import re, datetime as dt
from zoneinfo import ZoneInfo
from aether_tools import tools, set_result
from sp_shim import SP as sp, _rows_from_text, _sql

import sys as _s; _s.path.insert(0, ".aether/scripts")
from cc_config import SITE, SITE_ID, L, OWNER
import sp_shim as _shim
from aether_tools import args as _args
_GRAPH = bool((_args() or {}).get("graph_reads"))   # SQL surface closed for this run: read lists and calendar through Graph
if _GRAPH: _shim._sql_dead = True
CAL, PEOPLE, ACCTS = L["Calendar"], L["People"], L["Accounts"]
NY, UTC = ZoneInfo(OWNER["timezone"]), dt.timezone.utc
PUBLIC = {"gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "linkedin.com", "icloud.com", "live.com",
          OWNER["email"].split("@")[-1].lower()}   # the owner's own company domain is never treated as a customer

now = dt.datetime.now(NY)
start = (now - dt.timedelta(days=3)).replace(hour=0, minute=0, second=0, microsecond=0)
end = (now + dt.timedelta(days=15)).replace(hour=0, minute=0, second=0, microsecond=0)
iso = lambda d: d.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

def items(lid):
    return [dict(x["fields"], _id=int(x["id"])) for x in sp.ListListItems(site_id=SITE_ID, list_id=lid)["value"]]

def num(v):
    try: return int(float(v))
    except Exception: return None

accts = items(ACCTS)
canon = {}
for a in accts:
    if (a.get("Book") or "") == "Customer demo" or "demo" in str(a.get("Book", "")).lower(): continue
    canon[a["_id"]] = num(a.get("MergedInto")) or a["_id"]
book = {i for i in canon.values()}
GENERIC_WORDS = {"the", "bank", "first", "american", "america", "national", "general", "united", "new", "insurance", "group", "financial",
                 "capital", "life", "mutual", "global", "international", "standard", "state", "city", "western", "eastern", "northern",
                 "southern", "pacific", "atlantic", "federal", "royal", "great", "north", "south", "east", "west", "health", "trust",
                 "credit", "union", "company", "corporation", "holdings", "services", "partners", "associates", "university", "department"}
_cfg = __import__("cc_config").CFG
ALIASES = {**((_cfg.get("notebooks") or {}).get("aliases") or {}), **((_cfg.get("account_rules") or {}).get("aliases") or {})}   # short names per Accounts item ID
names = {}
for a in accts:
    if a["_id"] in canon and not num(a.get("MergedInto")):
        t = (a.get("Title") or "").strip()
        short = re.split(r"[ ,(]", t)[0] if t else ""
        # the first word of a name is used as a short name only when it is distinctive ("The", "Bank", "First" ... are not)
        if short.lower() in GENERIC_WORDS or len(short) < 4: short = ""
        for n in {t, short} | {str(x) for x in (ALIASES.get(str(a["_id"])) or [])}:
            if len(n) >= 3: names[n.lower()] = a["_id"]
email_acct, dom_acct = {}, {}
for p in items(PEOPLE):
    ar = canon.get(num(p.get("AccountRef")))
    em = (p.get("Email") or "").strip().lower()
    if ar and em and "@" in em:
        email_acct[em] = ar
        d = em.split("@")[1]
        if d not in PUBLIC: dom_acct.setdefault(d, {}).setdefault(ar, 0); dom_acct[d][ar] += 1
# a domain counts as a customer domain when 2+ stakeholders use it, or it is listed in settings (account_rules.customer_domains);
# one-off domains (a vendor or law firm someone was logged with) only match their exact email address
RULES = __import__("cc_config").CFG.get("account_rules", {})
dom_best = {d: max(c, key=c.get) for d, c in dom_acct.items() if sum(c.values()) >= 2}
for aid, doms in (RULES.get("customer_domains") or {}).items():
    if canon.get(int(aid)):
        for d in doms: dom_best[d.lower()] = canon[int(aid)]
NOT_CUSTOMER = {d.lower() for d in (RULES.get("partner_domains") or [])}
if canon and not email_acct and any(str(r.get("IsCustomer")).lower() in ("true", "1", "yes") for r in items(CAL) if not str(r.get("MeetingKey") or "").startswith("demo|")):
    # Never clear existing customer flags because the stakeholder read came back empty. On a new install (no customer
    # meetings stored yet) an empty stakeholder list is normal: the calendar still syncs, and meetings are recognised
    # as customer calls once stakeholders or customer_domains exist.
    raise RuntimeError("Stakeholder list (People) came back empty; calendar not updated so customer meetings keep their flags. Try again later.")

cols = "id, subject, startDateTime, endDateTime, organizer, attendees, attendeeCount, location, joinUrl, responseStatus, showAs, isCancelled, sensitivity, isAllDay, iCalUId"
def _graph_events():
    """Fallback when the SQL surface is throttled or closed: read the calendar view through Graph (times in UTC)."""
    import time as _t, json as _j, os as _o
    from urllib.parse import urlparse as _up, parse_qsl as _pq
    path = "/me/calendarView"
    params = {"startDateTime": iso(start), "endDateTime": iso(end), "$top": "100", "$orderby": "start/dateTime",
              "$select": "id,subject,start,end,organizer,attendees,location,onlineMeeting,responseStatus,showAs,isCancelled,sensitivity,isAllDay,iCalUId"}
    out = []
    for _ in range(10):
        p = None
        for attempt in range(3):
            try:
                p = tools.graph.QueryGraph(path=path, query_params=params, description="Reading calendar").payload
                if isinstance(p, dict) and "value" not in p and p.get("file_path"):
                    fp = p["file_path"]
                    if not _o.path.exists(fp): fp = _o.path.join("/mnt/workspace", fp)
                    p = _j.load(open(fp))
                if isinstance(p, str): p = _j.loads(p[p.find("{"):p.rfind("}") + 1])
                break
            except Exception as e:
                if attempt == 2: raise RuntimeError("Calendar read failed (Graph): " + str(e)[:300])
                _t.sleep(20 * (attempt + 1))
        for v in p.get("value", []):
            em = lambda x: ((x or {}).get("emailAddress") or {})
            att = [f"{em(a).get('name') or ''} <{em(a).get('address') or ''}>" for a in (v.get("attendees") or [])]
            out.append({"id": v.get("id"), "subject": v.get("subject"), "startDateTime": (v.get("start") or {}).get("dateTime"),
                        "endDateTime": (v.get("end") or {}).get("dateTime"), "organizer": em(v.get("organizer")).get("address") or "",
                        "attendees": "; ".join(att), "attendeeCount": len(att), "location": (v.get("location") or {}).get("displayName") or "",
                        "joinUrl": (v.get("onlineMeeting") or {}).get("joinUrl") or "", "responseStatus": (v.get("responseStatus") or {}).get("response") or "",
                        "showAs": v.get("showAs"), "isCancelled": v.get("isCancelled"), "sensitivity": v.get("sensitivity"),
                        "isAllDay": v.get("isAllDay"), "iCalUId": v.get("iCalUId")})
        nxt = p.get("@odata.nextLink") or p.get("next_link")
        if not nxt: break
        u = _up(nxt); path = u.path.split("/v1.0", 1)[-1]; params = dict(_pq(u.query))
    return out

try:
    if _GRAPH: raise RuntimeError("graph_reads")
    txt = _sql(f"SELECT TOP 400 {cols} FROM calendarView WHERE startDateTime BETWEEN '{iso(start)}' AND '{iso(end)}' ORDER BY startDateTime")
except Exception as _e:
    txt = "SQL refused: " + str(_e)[:200]
CAPPED = False
if "cols are tab-separated" in txt:
    evs = _rows_from_text(txt)
    if len(evs) >= 400 or not evs:   # hit the row cap, or the text did not parse: read the complete window through Graph instead
        try: evs = _graph_events() or evs
        except Exception: CAPPED = True
else:
    evs = _graph_events()
    if not evs: raise RuntimeError("Calendar read failed: " + txt[:300])
# an empty or capped read is never taken as "these meetings were removed"
SAFE_TO_REMOVE = bool(evs) and not CAPPED

def parse_dt(s):
    m = re.match(r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(:\d{2})?)", str(s))
    d = dt.datetime.fromisoformat(m.group(1) + "T" + (m.group(2) if m.group(3) else m.group(2) + ":00"))
    return d.replace(tzinfo=UTC).astimezone(NY)

def parse_day(s):
    m = re.match(r"(\d{4}-\d{2}-\d{2})", str(s))
    return dt.datetime.fromisoformat(m.group(1) + "T00:00:00").replace(tzinfo=NY)

def cap_att(att, limit=3800):
    out, n = [], 0
    for i, a in enumerate(att):
        if n + len(a) + 1 > limit:
            out.append(f"+{len(att) - i} more"); break
        out.append(a); n += len(a) + 1
    return "\n".join(out)

def fmt_t(d): return d.strftime("%I:%M %p").lstrip("0")
def fmt_d(d): return f"{d.strftime('%b')} {d.day}, {d.year}"
def truthy(v): return str(v).lower() in ("true", "1", "yes")

want = {}
for e in evs:
    if truthy(e.get("isCancelled")) or (e.get("responseStatus") or "") == "declined": continue
    if truthy(e.get("isAllDay")):
        # all-day events come back as midnight UTC; their date is the owner's local date (no time-zone shift)
        s, en = parse_day(e["startDateTime"]), parse_day(e["endDateTime"])
    else:
        s, en = parse_dt(e["startDateTime"]), parse_dt(e["endDateTime"])
    day = s.strftime("%Y-%m-%d")
    key = f"{e.get('iCalUId')}|{day}"
    private = (e.get("sensitivity") or "normal").lower() in ("private", "confidential")
    att_raw = e.get("attendees") or ""
    att = [a.strip() for a in str(att_raw).split(";") if a.strip()]
    emails = [m.lower() for a in att for m in re.findall(r"<([^>]+)>", a)] + [str(e.get("organizer") or "").lower()]
    votes = {}
    for em in emails:
        ar = email_acct.get(em) or (dom_best.get(em.split("@")[1]) if "@" in em else None)
        if ar: votes[ar] = votes.get(ar, 0) + 1
    subj = e.get("subject") or ""
    # external attendees from a domain that is not the owner's company, public mail or a known partner
    ext_doms = {m.split("@")[1] for m in emails if "@" in m and m.split("@")[1] not in PUBLIC and m.split("@")[1] not in NOT_CUSTOMER}
    if not votes and ext_doms:
        # account named in the subject counts only when an external attendee joins and none of the
        # external attendees belongs to a different account (an internal prep call named after an account is not a customer call)
        if not any(dom_best.get(d) for d in ext_doms):
            for n, ar in names.items():
                if re.search(r"\b" + re.escape(n) + r"\b", subj.lower()): votes[ar] = 1; break
    acct = max(votes, key=votes.get) if votes else None
    ext = bool(ext_doms)
    f = {
        "Title": "Private appointment" if private else (subj or "(no subject)")[:250],
        "StartUtc": iso(s), "EndUtc": iso(en), "DayKey": day, "MeetingDate": fmt_d(s), "MeetingTime": fmt_t(s), "EndTime": fmt_t(en),
        "Organizer": "" if private else str(e.get("organizer") or "")[:250],
        "Attendees": "" if private else cap_att(att),
        "AttendeeCount": 0 if private else (num(e.get("attendeeCount")) or len(att)),
        "Location": "" if private else str(e.get("location") or "")[:250],
        "JoinUrl": "" if private else str(e.get("joinUrl") or "")[:3800],
        "EventId": str(e.get("id") or ""), "MeetingKey": key[:250],
        "ResponseStatus": str(e.get("responseStatus") or ""), "ShowAs": str(e.get("showAs") or ""),
        "IsPrivate": private, "IsCustomer": bool(acct) and ext and not private, "IsCancelled": False,
        "IsAllDay": truthy(e.get("isAllDay")), "AccountRef": acct if not private else None,
    }
    want[key] = f

cur = {r.get("MeetingKey"): r for r in items(CAL) if not str(r.get("MeetingKey") or "").startswith("demo|")}
stamp = now.strftime("%b %d, %Y %I:%M %p").replace(" 0", " ")
create, upd, gone = [], 0, 0
CMP = [k for k in next(iter(want.values()), {}).keys()]
def same(a, b):
    if isinstance(b, bool): return truthy(a) == b
    if b is None or b == "": return a in (None, "", "-")
    if isinstance(b, int): return num(a) == b
    return str(a or "") == str(b)
lo, hi = start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")
# MOVED INVITES: a single (non-series) meeting moved to another day changes its MeetingKey (iCalUId|date).
# Re-key the existing row instead of marking the old day cancelled and adding a new row, so it is not shown as cancelled.
moved = 0
if SAFE_TO_REMOVE:
    uid = lambda k: str(k).split("|", 1)[0]
    new_by_uid, old_by_uid = {}, {}
    for k in want:
        if k not in cur: new_by_uid.setdefault(uid(k), []).append(k)
    for k, r in cur.items():
        if k not in want and lo <= (r.get("DayKey") or "") < hi and not truthy(r.get("IsCancelled")):
            old_by_uid.setdefault(uid(k), []).append(k)
    all_uid = {}
    for k in want: all_uid[uid(k)] = all_uid.get(uid(k), 0) + 1
    for u, olds in old_by_uid.items():
        news = new_by_uid.get(u) or []
        if u and len(olds) == 1 and len(news) == 1 and all_uid.get(u) == 1:
            r = cur.pop(olds[0]); nk = news[0]
            r["MeetingKey"] = nk; cur[nk] = r
            sp.UpdateListItem(site_id=SITE_ID, list_id=CAL, item_id=str(r["_id"]), fields={**want[nk], "SyncedOn": stamp})
            r.update(want[nk]); moved += 1
for k, f in want.items():
    r = cur.get(k)
    if not r:
        create.append({"list_id": CAL, "fields": {**f, "SyncedOn": stamp}}); continue
    diff = {c: f[c] for c in CMP if not same(r.get(c), f[c])}
    if diff:
        diff["SyncedOn"] = stamp
        sp.UpdateListItem(site_id=SITE_ID, list_id=CAL, item_id=str(r["_id"]), fields=diff); upd += 1
for k, r in cur.items():
    d = r.get("DayKey") or ""
    if SAFE_TO_REMOVE and k not in want and lo <= d < hi and not truthy(r.get("IsCancelled")):
        sp.UpdateListItem(site_id=SITE_ID, list_id=CAL, item_id=str(r["_id"]), fields={"IsCancelled": True, "SyncedOn": stamp}); gone += 1
created_n, create_failed = 0, []
for i in range(0, len(create), 50):
    r = sp.CreateListItems(site_url=SITE, items=create[i:i + 50], operation_id=f"cal-{now.strftime('%Y%m%d%H%M')}-{i}")
    for x in (r.payload.get("results") or []):
        if x.get("itemId"): created_n += 1
        else: create_failed.append(f"{x.get('httpStatus')} {x.get('errorMessage') or x.get('category')}"[:120])
cust = sum(1 for f in want.values() if f["IsCustomer"])
set_result({"window": f"{lo} to {hi}", "events": len(want), "customer_meetings": cust, "created": created_n, "create_failed": len(create_failed), "create_errors": create_failed[:3], "updated": upd, "moved": moved, "removed_or_cancelled": gone})
