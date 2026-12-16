"""Recurring stakeholder refresh (scheduled step 5): CRM contacts + opportunity contact connections -> People, OppRoles, InfluenceLinks.
args: {"dry": true|false, "max_create": 50, "account_contacts": true, "filter": "smart"|"all", "per_account": 15}
filter "smart" (default): deal contacts are always added; other account contacts only when CRM shows engagement,
a buying signal (purchasing authority, decision-maker tag, supporter/detractor) or a senior title, capped at per_account.
Never deletes; never overwrites a BuyingRole whose RoleEvidence does not start with "<CRM_LABEL>:"; skips demo, merged and handed-off accounts."""
import sys, json, os, re, datetime, hashlib
from collections import Counter
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from dv_shim import DV as dv, FV, LN
from sp_shim import SP
from cc_config import CFG, SITE, SITE_ID, L, MY_BOOK, CRM_SCHEMA, CRM_LABEL, need_crm_user

need_crm_user()
A = args() or {}
DRY = bool(A.get("dry")); MAXC = int(A.get("max_create", 50)); ACCT_CONTACTS = A.get("account_contacts", True)
SCFG = CFG.get("stakeholders", {})
FILTER = A.get("filter", SCFG.get("filter", "smart")); PER_ACCT = int(A.get("per_account", SCFG.get("per_account", 15)))
MAXC = int(A.get("max_create", SCFG.get("max_create", MAXC)))
ACCT_OK = SCFG.get("account_contacts_approved") is True

CF = CRM_SCHEMA.get("contact_fields") or {}
C_NAME = CF.get("fullname") or "fullname"
C_TITLE = CF.get("jobtitle") or "jobtitle"
C_EMAIL = CF.get("email") or "emailaddress1"
C_ACCT = CF.get("account_lookup") or "_parentcustomerid_value"
C_MGR = CF.get("manager") or "_parentcontactid_value"
C_ATT = CF.get("attitude") or ""
C_AUTH = CF.get("authority") or "accountrolecode"
C_TAG = CF.get("decision_tag") or "msdyn_decisioninfluencetag"
C_LI = CF.get("linkedin") or "websiteurl"
C_MAIL_INT = CF.get("mail_interactions") or ""
C_MTG_INT = CF.get("meeting_interactions") or ""

D = "working/stake/refresh"; os.makedirs(D, exist_ok=True)
stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d")

def _op(keys):
    return hashlib.sha1(json.dumps(sorted(str(k) for k in keys)).encode()).hexdigest()[:20]

def rows(r):
    p = getattr(r, "payload", r)
    if isinstance(p, list): return p
    if isinstance(p, dict):
        for k in ("value", "rows", "results"):
            if isinstance(p.get(k), list): return p[k]
    if isinstance(p, str) and "[" in p:
        try: return json.loads(p[p.find("["):p.rfind("]") + 1])
        except Exception: return []
    return []

def sp_all(name):
    out, link = [], None
    for _ in range(50):
        r = SP.ListListItems(next_link=link) if link else SP.ListListItems(site_id=SITE_ID, list_id=L[name], top=1000)
        for v in r.payload.get("value", []):
            f = dict(v.get("fields", {})); f["_id"] = int(v["id"]); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

def I(x):
    try: return int(float(x))
    except Exception: return None

norm = lambda s: re.sub(r"[^a-z]", "", (s or "").lower())

acc = sp_all("Accounts"); opps = sp_all("Opportunities"); people = sp_all("People"); roles = sp_all("OppRoles"); links = sp_all("InfluenceLinks")
ok_acc = {}
for a in acc:
    if a.get("Book") != MY_BOOK or (a.get("HandoffStatus") or "") == "Handed off": continue
    ok_acc[a["_id"]] = I(a.get("MergedInto")) or a["_id"]
eligible = set(ok_acc.values())
sp_opps = {o["CrmGuid"].lower(): o for o in opps if o.get("CrmGuid") and ok_acc.get(I(o.get("AccountRef")))}

open_opps, crm_acct = {}, {}
guids = list(sp_opps)
for i in range(0, len(guids), 40):
    vals = "".join(f"<value>{g}</value>" for g in guids[i:i + 40])
    fx = f'<fetch top="50"><entity name="opportunity"><attribute name="opportunityid"/><attribute name="statecode"/><attribute name="parentaccountid"/><filter><condition attribute="opportunityid" operator="in">{vals}</condition></filter></entity></fetch>'
    for r in rows(dv.read_query(tableName="opportunities", fetchXml=fx)):
        if r.get("statecode") not in (0, "0", "Open"): continue
        g = r["opportunityid"].lower(); o = sp_opps[g]
        sa = ok_acc[I(o["AccountRef"])]
        open_opps[g] = {"ref": o["_id"], "acct": sa}
        if r.get("_parentaccountid_value"): crm_acct.setdefault(r["_parentaccountid_value"].lower(), sa)

SEL_COLS = [c for c in ["contactid", C_NAME, C_TITLE, C_EMAIL, C_ACCT, C_MGR, C_ATT, C_AUTH, C_TAG, C_LI, C_MAIL_INT, C_MTG_INT] if c]
SEL = ",".join(dict.fromkeys(SEL_COLS))
contacts = {}

def keep(r, sa):
    cid = r["contactid"].lower()
    c = contacts.get(cid) or {"id": cid, "acct": sa}
    crm_int = (int(r.get(C_MAIL_INT) or 0) if C_MAIL_INT else 0) + (int(r.get(C_MTG_INT) or 0) if C_MTG_INT else 0)
    c.update({
        "name": r.get(C_NAME),
        "title": r.get(C_TITLE),
        "email": (r.get(C_EMAIL) or "").strip().lower() or None,
        "manager": (r.get(C_MGR) or "").lower() or None if C_MGR else None,
        "attitude": (r.get(C_ATT + FV) or r.get(C_ATT)) if C_ATT else None,
        "authority": (r.get(C_AUTH + FV) or r.get(C_AUTH)) if C_AUTH else None,
        "tag": (r.get(C_TAG + FV) or r.get(C_TAG)) if C_TAG else None,
        "linkedin": r.get(C_LI) if C_LI else None,
        "crm_int": crm_int,
    })
    contacts[cid] = c

conn = {}
try:
    dv.prefetch("connections", "_record1id_value", list(open_opps), "_record2id_value", extra=[{"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}], chunk=20)
except Exception as e:
    print(f"batched connection read failed: {str(e)[:200]}")
for g, o in open_opps.items():
    rs = rows(dv.read_query(tableName="connections", filters=[{"column": "_record1id_value", "operator": "eq", "value": g, "valueType": "guid"},
                                                          {"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}],
                            select="_record2id_value", top=50))
    cids = [r["_record2id_value"].lower() for r in rs if r.get("_record2id_value") and r.get("_record2id_value" + LN) == "contact"]
    if cids: conn[g] = cids
stats = {"open_opps": len(open_opps), "crm_accounts": len(crm_acct), "connections": sum(len(v) for v in conn.values())}

acct_pages_capped = []
if ACCT_CONTACTS:
    for ma, sa in crm_acct.items():
        f = [{"column": C_ACCT, "operator": "eq", "value": ma, "valueType": "guid"}, {"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}]
        rs = rows(dv.read_query(tableName="contacts", filters=f, select=SEL + ",createdon", orderBy="createdon desc", top=200))
        for r in rs: keep(r, sa)
        if len(rs) >= 200: acct_pages_capped.append(ma)

need = {c for v in conn.values() for c in v} | {(p.get("CrmContactGuid") or "").lower() for p in people if p.get("CrmContactGuid") and I(p.get("AccountRef")) in eligible}
need = [c for c in need if c and c not in contacts]
opp_acct = {c: open_opps[g]["acct"] for g, v in conn.items() for c in v}
pacct = {(p.get("CrmContactGuid") or "").lower(): I(p.get("AccountRef")) for p in people if p.get("CrmContactGuid")}
for i in range(0, len(need), 40):
    part = need[i:i + 40]
    for r in rows(dv.read_query(tableName="contacts", filters=[{"column": "contactid", "operator": "in", "value": part}], select=SEL + ",statecode", top=50)):
        cid = r["contactid"].lower()
        keep(r, opp_acct.get(cid) or pacct.get(cid))
stats["crm_contacts_read"] = len(contacts)

by_guid = {(p.get("CrmContactGuid") or "").lower(): p for p in people if p.get("CrmContactGuid")}
by_email = {}
for p in people:
    if p.get("Email"): by_email.setdefault((I(p.get("AccountRef")), p["Email"].strip().lower()), p); by_email.setdefault((None, p["Email"].strip().lower()), p)
by_name = {(I(p.get("AccountRef")), norm(p.get("Title"))): p for p in people if p.get("Title")}
updates, creates, role_changes = {}, [], []
pid_of = {}
for cid, c in contacts.items():
    sa = c.get("acct")
    if not sa or sa not in eligible or not c.get("name"): continue
    p = by_guid.get(cid) or (c["email"] and (by_email.get((sa, c["email"])) or by_email.get((None, c["email"])))) or by_name.get((sa, norm(c["name"])))
    if p is not None and I(p.get("AccountRef")) not in eligible: continue
    auth_str = str(c.get("authority") or "").lower()
    is_dm = auth_str in ("has authority", "decision maker", "1") or (c.get("tag") or "").lower().startswith("decision maker")
    if p is not None:
        pid_of[cid] = p["_id"]
        li_url = c.get("linkedin") if str(c.get("linkedin") or "").startswith("https://") else None
        want = {"JobTitle": c.get("title"), "Email": c.get("email"), "CrmContactGuid": cid, "LinkedInUrl": li_url, "CrmAttitude": c.get("attitude")}
        diff = {k: (v[:255] if isinstance(v, str) else v) for k, v in want.items() if v and str(p.get(k) or "").strip().lower() != str(v).strip().lower()}
        if diff.get("Email") and p.get("Email"): diff.pop("Email")
        src = [s.strip() for s in (p.get("Sources") or "").split(",") if s.strip()]
        if "My title" in src and "JobTitle" in diff:
            diff.pop("JobTitle")
            if c.get("title") and not p.get("TitleChanged"): diff["TitleChanged"] = True
        if CRM_LABEL not in src: diff["Sources"] = ", ".join(src + [CRM_LABEL])
        role = p.get("BuyingRole") or "Unknown"
        if role == "Unknown":
            inter = sum(int(float(p.get(k) or 0)) for k in ("Emails", "Chats", "Meetings")) + int(c.get("crm_int") or 0)
            nr = None
            if is_dm:
                nr = ("Economic Buyer", "Medium", f"{CRM_LABEL}: decision maker / purchasing authority")
            elif c.get("attitude") == "Detractor":
                nr = ("Blocker", "Medium", f"{CRM_LABEL}: detractor")
            elif c.get("attitude") == "Supporter" and inter > 0:
                nr = ("Champion", "Low", f"{CRM_LABEL}: supporter")
            if nr:
                diff.update({"BuyingRole": nr[0], "RoleConfidence": nr[1], "RoleEvidence": nr[2]}); role_changes.append((p.get("Title"), sa, nr[0]))
        if diff: updates[p["_id"]] = diff
    else:
        li_url = c.get("linkedin") if str(c.get("linkedin") or "").startswith("https://") else None
        f = {"Title": c["name"][:255], "PersonKey": (("e:" + c["email"]) if c.get("email") else ("c:" + cid))[:255], "AccountRef": sa, "Sources": CRM_LABEL,
             "BuyingRole": "Unknown", "CrmContactGuid": cid, "Emails": 0, "Chats": 0, "Meetings": 0}
        for k, v in {"JobTitle": c.get("title"), "Email": c.get("email"), "LinkedInUrl": li_url, "CrmAttitude": c.get("attitude")}.items():
            if v: f[k] = v[:255]
        if is_dm:
            f.update({"BuyingRole": "Economic Buyer", "RoleConfidence": "Medium", "RoleEvidence": f"{CRM_LABEL}: decision maker / purchasing authority"})
        elif c.get("attitude") == "Detractor":
            f.update({"BuyingRole": "Blocker", "RoleConfidence": "Medium", "RoleEvidence": f"{CRM_LABEL}: detractor"})
        elif c.get("attitude") == "Supporter" and (c.get("crm_int") or 0) > 0:
            f.update({"BuyingRole": "Champion", "RoleConfidence": "Low", "RoleEvidence": f"{CRM_LABEL}: supporter"})
        if f["BuyingRole"] != "Unknown": role_changes.append((c["name"], sa, f["BuyingRole"]))
        creates.append((0 if cid in opp_acct else 1, cid, f))

SENIOR = re.compile(r"\b(chief|ceo|cfo|cio|cto|coo|cdo|cdao|caio|ciso|cro|cmo|president|vice president|svp|evp|avp|vp|head of|global head|managing director|md)\b", re.I)
def score(cid, f):
    c = contacts[cid]; sc = 0
    if f["BuyingRole"] != "Unknown": sc += 4
    if c.get("attitude") in ("Supporter", "Detractor"): sc += 2
    if SENIOR.search(c.get("title") or ""): sc += 2
    if (c.get("crm_int") or 0) > 0: sc += 1 + min(3, int(c.get("crm_int") or 0) // 5)
    return sc

skipped_acct = 0
if FILTER == "smart":
    kept, per = [], {}
    acct_only = sorted([x for x in creates if x[0] == 1], key=lambda x: -score(x[1], x[2]))
    for x in acct_only:
        if score(x[1], x[2]) <= 0: skipped_acct += 1; continue
        a = x[2]["AccountRef"]
        if per.get(a, 0) >= PER_ACCT: skipped_acct += 1; continue
        per[a] = per.get(a, 0) + 1; kept.append(x)
    creates = [x for x in creates if x[0] == 0] + kept
creates.sort(key=lambda x: x[0])
stats.update({"people_matched": len(pid_of), "people_to_update": len(updates), "people_new_candidates": len(creates),
              "new_from_opportunities": sum(1 for x in creates if x[0] == 0), "new_from_accounts_only": sum(1 for x in creates if x[0] == 1),
              "accounts_over_200_contacts": len(acct_pages_capped), "filter": FILTER, "per_account_cap": PER_ACCT,
              "account_contacts_left_in_crm": skipped_acct, "account_contacts_approved": ACCT_OK})
stats["new_by_account"] = dict(Counter(next((a["Title"] for a in acc if a["_id"] == f["AccountRef"]), "?") for _, _, f in creates).most_common())
stats["roles_set"] = [f"{n} ({next((a['Title'] for a in acc if a['_id'] == s), s)}): {r}" for n, s, r in role_changes][:30]
if DRY:
    json.dump({"stats": stats, "updates": updates, "creates": [f for _, _, f in creates][:50]}, open(f"{D}/dry.json", "w", encoding="utf-8"), default=str)
    set_result(stats); raise SystemExit

res = {"updated": 0, "created": 0, "create_failed": 0, "opproles": 0, "reports_links": 0, "influence_links": 0}
if not ACCT_OK:
    held = [x for x in creates if x[0] == 1]
    res["account_contacts_awaiting_ok"] = len(held)
    res["awaiting_ok_by_account"] = dict(Counter(next((a["Title"] for a in acc if a["_id"] == f["AccountRef"]), "?") for _, _, f in held).most_common())
    creates = [x for x in creates if x[0] == 0]
for pid, diff in updates.items():
    try: SP.UpdateListItem(site_id=SITE_ID, list_id=L["People"], item_id=str(pid), fields=diff); res["updated"] += 1
    except Exception as e: res.setdefault("update_errors", []).append(f"{pid}: {str(e)[:120]}")
todo = creates[:MAXC]; res["deferred_to_next_run"] = max(0, len(creates) - MAXC)
for i in range(0, len(todo), 50):
    chunk = todo[i:i + 50]
    r = SP.CreateListItems(site_url=SITE, operation_id="stake-" + _op([cid for _, cid, _ in chunk]), items=[{"list_id": L["People"], "fields": f} for _, _, f in chunk])
    for (_, cid, f), x in zip(chunk, getattr(r, "payload", r)["results"]):
        if x.get("itemId"): pid_of[cid] = int(x["itemId"]); res["created"] += 1
        else: res["create_failed"] += 1

role_of = {p["_id"]: p.get("BuyingRole") or "Unknown" for p in people}
for pid, d in updates.items():
    if d.get("BuyingRole"): role_of[pid] = d["BuyingRole"]
for _, cid, f in creates:
    if pid_of.get(cid): role_of[pid_of[cid]] = f["BuyingRole"]
have_roles = {(I(r.get("PersonRef")), I(r.get("OpportunityRef"))) for r in roles}
new_roles, gained = [], set()
for g, cids in conn.items():
    oref, sa = open_opps[g]["ref"], open_opps[g]["acct"]
    for cid in cids:
        pid = pid_of.get(cid)
        if not pid or (pid, oref) in have_roles: continue
        rl = role_of.get(pid, "Unknown")
        new_roles.append({"Title": rl, "Role": rl, "Source": f"{CRM_LABEL} deal stakeholder", "PersonRef": pid, "OpportunityRef": oref, "AccountRef": sa})
        have_roles.add((pid, oref)); gained.add(oref)
for i in range(0, len(new_roles), 50):
    r = SP.CreateListItems(site_url=SITE, operation_id="stakeroles-" + _op([(f.get("PersonRef"), f.get("OpportunityRef")) for f in new_roles[i:i + 50]]), items=[{"list_id": L["OppRoles"], "fields": f} for f in new_roles[i:i + 50]])
    res["opproles"] += sum(1 for x in getattr(r, "payload", r)["results"] if x.get("itemId"))

have_links = {(I(l.get("FromRef")), I(l.get("ToRef")), l.get("Kind"), I(l.get("OpportunityRef"))) for l in links}
new_links = []
for cid, c in contacts.items():
    a, b = pid_of.get(cid), pid_of.get(c.get("manager") or "")
    if a and b and a != b and (a, b, "Reports to", None) not in have_links:
        new_links.append({"Title": "Reports to", "Kind": "Reports to", "Basis": f"{CRM_LABEL} manager field", "FromRef": a, "ToRef": b, "AccountRef": c["acct"]})
        have_links.add((a, b, "Reports to", None))
res["reports_links"] = len(new_links)

all_roles = roles + new_roles
for oref in gained:
    rs = [r for r in all_roles if I(r.get("OpportunityRef")) == oref]
    g = {}
    for r in rs: g.setdefault(r.get("Role") or "Unknown", []).append(I(r.get("PersonRef")))
    sa = I(rs[0].get("AccountRef"))
    eb, ch, tdm = g.get("Economic Buyer", []), g.get("Champion", []), g.get("Technical Decision Maker", [])
    pairs = [(x, y) for x in ch for y in eb] + [(x, y) for x in tdm for y in (ch or eb)] + [(x, y) for x in g.get("Blocker", []) for y in eb]
    for k in ("Influencer", "Coach", "End User"):
        pairs += [(x, y) for x in g.get(k, []) for y in (tdm or ch or eb)]
    for x, y in pairs:
        if x and y and x != y and (x, y, "Influences", oref) not in have_links:
            new_links.append({"Title": "Influences", "Kind": "Influences", "Basis": "Inferred from buying roles", "FromRef": x, "ToRef": y, "AccountRef": sa, "OpportunityRef": oref})
            have_links.add((x, y, "Influences", oref)); res["influence_links"] += 1
for i in range(0, len(new_links), 50):
    SP.CreateListItems(site_url=SITE, operation_id="stakelinks-" + _op([(f.get("FromRef"), f.get("ToRef"), f.get("Kind")) for f in new_links[i:i + 50]]), items=[{"list_id": L["InfluenceLinks"], "fields": f} for f in new_links[i:i + 50]])
res.update(stats)
json.dump(res, open(f"{D}/result_{stamp}.json", "w", encoding="utf-8"), default=str)
set_result(res)
