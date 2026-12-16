"""Mark the customer people the owner has actually met, and add met customer attendees who are not in People yet.
Sources of 'met' (evidence of attendance, not just an invite): the Attendees of call notes (Notes list, taken from the
transcript, meeting chat, recap or the owner's own notes) and, only when that call note has real content but no attendee
list, the customer invitees of that meeting. A calendar invite alone never counts as met (Dec 7 2026 fix). Adds "Met" to People.Sources (the app's
"Only people I've met" filter reads it). New people get BuyingRole Unknown and Sources "Met".
Never deletes or changes buying roles. Skips demo and handed-off accounts. args: {"dry": bool}"""
import re, sys, json, datetime as dt
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP as sp
from cc_config import SITE, SITE_ID, L, CFG, OWNER, OWNER_DOMAIN, VENDOR_NAME
from zoneinfo import ZoneInfo

DRY = bool((args() or {}).get("dry"))
PUBLIC = {"gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "linkedin.com", "icloud.com", "live.com", OWNER_DOMAIN}
RULES = CFG.get("account_rules", {})
PARTNER = {d.lower() for d in (RULES.get("partner_domains") or [])}
now = dt.datetime.now(ZoneInfo(OWNER["timezone"]))

def items(lid, fields=None):
    out, link = [], None
    for _ in range(30):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=SITE_ID, list_id=lid, top=1000, **({"fields": fields} if fields else {}))
        for v in r.payload.get("value", []):
            f = dict(v["fields"]); f["_id"] = int(v["id"]); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out
def num(v):
    try: return int(float(v))
    except Exception: return None
def truthy(v): return str(v).lower() in ("true", "1", "yes")
def norm(n): return re.sub(r"\s+", " ", re.sub(r"[^a-z ]", "", (n or "").lower())).strip()

accts = items(L["Accounts"])
canon = {}
for a in accts:
    if (a.get("Book") or "") != "My book" or (a.get("HandoffStatus") or "") == "Handed off": continue
    canon[a["_id"]] = num(a.get("MergedInto")) or a["_id"]
people = items(L["People"])
by_email, by_name = {}, {}
dom = {}
for p in people:
    ar = canon.get(num(p.get("AccountRef")))
    em = (p.get("Email") or "").strip().lower()
    if em: by_email[em] = p
    if ar: by_name[(ar, norm(p.get("Title")))] = p
    if ar and "@" in em and em.split("@")[1] not in PUBLIC:
        dom.setdefault(em.split("@")[1], {}).setdefault(ar, 0); dom[em.split("@")[1]][ar] += 1
dom_best = {d: max(c, key=c.get) for d, c in dom.items() if sum(c.values()) >= 2}
for aid, ds in (RULES.get("customer_domains") or {}).items():
    if canon.get(int(aid)):
        for d in ds: dom_best[d.lower()] = canon[int(aid)]

met = {}       # people row id -> evidence
new = {}       # email -> fields
notes = items(L["Notes"], ["Title", "Attendees", "AccountRef", "NoteDate", "MeetingKey", "Source"])
# meetings whose call note proves the session happened but lists no attendees: invitees are the best evidence
INVITE_OK = {str(n.get("MeetingKey")) for n in notes if n.get("MeetingKey") and (n.get("Source") or "") not in ("", "Calendar only")
             and not (n.get("Attendees") or "").strip()}
# 1) calendar: customer meetings the owner attended AND that have a call note with content
for c in items(L["Calendar"]):
    if str(c.get("MeetingKey") or "") not in INVITE_OK: continue
    if str(c.get("MeetingKey") or "").startswith("demo|") or truthy(c.get("IsCancelled")) or not truthy(c.get("IsCustomer")): continue
    if (c.get("ResponseStatus") or "") not in ("accepted", "organizer"): continue
    if (c.get("Title") or "").startswith("Following:"): continue
    try:
        if dt.datetime.fromisoformat(str(c.get("StartUtc")).replace("Z", "+00:00")) > now: continue
    except Exception: continue
    for ln in (c.get("Attendees") or "").splitlines():
        m = re.match(r"\s*(.*?)\s*<([^>]+@[^>]+)>", ln)
        if not m: continue
        name, em = m.group(1).strip(), m.group(2).strip().lower()
        d = em.split("@")[1]
        if d in PUBLIC or d in PARTNER: continue
        # meeting rooms and shared mailboxes are not people
        if re.match(r"^(rm\d|room|conf(erence)?\b|mtg|boardroom)", name.lower()) or re.search(r"\b(room|conference rm|resource)\b", name.lower()) or re.match(r"^rm\d", em): continue
        p = by_email.get(em)
        if p:
            if canon.get(num(p.get("AccountRef"))): met.setdefault(p["_id"], f"Calendar: {c.get('Title')}, {c.get('DayKey')}")
            continue
        ar = dom_best.get(d)
        if not ar: continue
        if "," in name: last, first = [x.strip() for x in name.split(",", 1)]; name = f"{first.split('(')[0].strip()} {last}".strip()
        if "@" in name or not name.strip(): name = em.split("@")[0]
        if " " not in name and "." in name: name = " ".join(w.capitalize() for w in name.split("."))
        if (ar, norm(name)) in by_name:
            met.setdefault(by_name[(ar, norm(name))]["_id"], f"Calendar: {c.get('Title')}, {c.get('DayKey')}"); continue
        new.setdefault(em, {"Title": (name or em.split("@")[0])[:255], "Email": em, "PersonKey": f"e:{em}", "AccountRef": ar,
                            "Sources": "Met", "BuyingRole": "Unknown", "Notes": f"Added from meeting: {c.get('Title')} ({c.get('MeetingDate')})"[:255]})
# 2) call notes attendees "Name (Company)"
for n in notes:
    ar = canon.get(num(n.get("AccountRef")))
    if not ar: continue
    for ln in (n.get("Attendees") or "").splitlines():
        m = re.match(r"\s*(.*?)\s*\(([^)]*)\)\s*$", ln)
        own_co = (VENDOR_NAME or OWNER_DOMAIN.split(".")[0]).lower()
        if not m or (own_co and own_co in m.group(2).lower()): continue
        p = by_name.get((ar, norm(m.group(1))))
        if p: met.setdefault(p["_id"], f"Call: {n.get('Title')}, {n.get('NoteDate')}")

pid = {p["_id"]: p for p in people}
updates = [(i, ev) for i, ev in met.items() if "met" not in [s.strip().lower() for s in (pid[i].get("Sources") or "").split(",")]]
res = {"met_people": len(met), "sources_to_update": len(updates), "new_people": len(new), "dry": DRY,
       "new_examples": [f"{v['Title']} <{k}>" for k, v in list(new.items())[:8]], "updated": 0, "created": 0, "errors": []}
if not DRY:
    for i, ev in updates:
        src = pid[i].get("Sources") or ""
        try:
            sp.UpdateListItem(site_id=SITE_ID, list_id=L["People"], item_id=str(i), fields={"Sources": (src + ", Met") if src else "Met"}); res["updated"] += 1
        except Exception as e:
            res["errors"].append(f"update {i}: {str(e)[:120]}")
    batch = [{"list_id": L["People"], "fields": f} for f in new.values()]
    stamp = now.strftime("%Y%m%d%H%M")
    for k in range(0, len(batch), 50):
        r = sp.CreateListItems(site_url=SITE, items=batch[k:k + 50], operation_id=f"met-{stamp}-{k}")
        for x in (r.payload.get("results") or []):
            if x.get("itemId"): res["created"] += 1
            else: res["errors"].append(f"create: {x.get('httpStatus')} {x.get('errorMessage') or x.get('category')}"[:150])
set_result(res)
