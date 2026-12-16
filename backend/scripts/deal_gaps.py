"""Deal gaps: open CRM opportunities where the owner is doing work (owns activities on the opportunity or its milestones,
or owns one of its milestones) but is NOT yet on the deal team.
Adds each such opportunity (and its open milestones) to the app so it shows with the "Join opportunity team" button.
Read-only on CRM. Only for "My book" accounts (matched by ExternalAccountId). args: {"dry": bool}"""
import json, datetime, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import log, set_result, args
from dv_shim import DV as dv, FV, LN, PK
from sp_shim import SP as sp
from cc_config import (
    ME, ME_ID, ORG, FY_START, SITE, SITE_ID, L, MY_BOOK,
    EXCLUDED_IDS, CRM_SCHEMA, CRM_LABEL, ACTIVITY_LABEL, need_crm_user,
)

DRY = bool((args() or {}).get("dry"))
need_crm_user()
STATUS = {"On Track": "On track", "Blocked": "Blocked", "At Risk": "At risk", "Completed": "Completed", "Open": "On track"}
ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
MS_PK = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
DT_ENT = ENT.get("dealteams") or ""
AF = CRM_SCHEMA.get("account_fields") or {}
OF = CRM_SCHEMA.get("opportunity_fields") or {}
MF = CRM_SCHEMA.get("milestone_fields") or {}
DF = CRM_SCHEMA.get("dealteam_fields") or {}
WL_PREFIXES = tuple(CRM_SCHEMA.get("highlight_workload_prefixes") or ["Data:", "AI:", "Cloud:"])

ACC_EXT_COL = AF.get("external_id") or "accountnumber"
OPP_NAME_COL = OF.get("name") or "name"
OPP_NUM_COL = OF.get("number") or "opportunityid"
OPP_VAL_COL = OF.get("estimated_value") or "estimatedvalue"
OPP_CLOSE_COL = OF.get("close_date") or "estimatedclosedate"
OPP_STAGE_COL = OF.get("stage") or "stepname"
OPP_ACCT_COL = OF.get("account_lookup") or "_parentaccountid_value"
OPP_OWNER_COL = OF.get("owner_lookup") or "_ownerid_value"

res = {"checked": 0, "added": [], "milestones_added": 0, "not_in_book": [], "errors": [], "dry": DRY}

def rows(r):
    p = getattr(r, "payload", r)
    if isinstance(p, list): return p
    if isinstance(p, dict):
        for k in ("value", "rows", "results"):
            if isinstance(p.get(k), list): return p[k]
    t = str(p); i = t.find("[")
    try: return json.loads(t[i:t.rfind("]") + 1]) if i >= 0 else []
    except Exception: return []

def fmt(d):
    if not d: return None
    try: return datetime.date.fromisoformat(str(d)[:10]).strftime("%b %-d, %Y")
    except Exception: return str(d)[:40]

def sp_all(lid, fields):
    out, link = [], None
    for _ in range(50):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=SITE_ID, list_id=lid, fields=fields, top=1000)
        for v in r.payload.get("value", []):
            f = dict(v["fields"]); f["_id"] = int(v["id"]); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

def q(table, filters, select, top=50, **kw):
    return rows(dv.read_query(tableName=table, orgName=ORG, filters=filters, select=select, top=top, **kw))

G = lambda col, v: {"column": col, "operator": "eq", "value": v, "valueType": "guid"}

try:
    q("tasks", [G("_ownerid_value", ME_ID)], "activityid", top=1)
except Exception as e:
    set_result({**res, "crm_unavailable": f"{CRM_LABEL} tools unavailable in this session: {str(e)[:250]}"}); raise SystemExit

acc = sp_all(L["Accounts"], ["Title", "Book", "ExternalAccountId", "MergedInto", "HandoffStatus"])
by_ext = {}
for a in acc:
    if a.get("Book") != MY_BOOK or a.get("MergedInto") or a.get("HandoffStatus") == "Handed off" or not a.get("ExternalAccountId"):
        continue
    ext = str(int(float(a["ExternalAccountId"]))) if isinstance(a["ExternalAccountId"], (int, float)) else str(a["ExternalAccountId"]).strip()
    by_ext.setdefault(ext, a["_id"])

opps = sp_all(L["Opportunities"], ["CrmGuid", "CrmId"])
have = {(o.get("CrmGuid") or "").lower() for o in opps}
have_num = {o.get("CrmId") for o in opps}
ms_have = {m.get("CrmNumber") for m in sp_all(L["Milestones"], ["CrmNumber"])}

cand = {}
_tasks = q("tasks", [G("_ownerid_value", ME_ID), {"column": "createdon", "operator": "ge", "value": FY_START + "T00:00:00Z", "valueType": "datetime"}],
           "subject,_regardingobjectid_value,createdon", top=3000, orderBy="createdon desc")
REG_LN = "_regardingobjectid_value" + LN
if MS_ENT and MF.get("opportunity_lookup"):
    try:
        dv.prefetch("milestones", MS_PK, [t.get("_regardingobjectid_value") for t in _tasks if t.get(REG_LN) == MS_ENT], MF["opportunity_lookup"])
    except Exception as e:
        log(f"batched milestone read failed: {str(e)[:200]}")

for t in _tasks:
    rid, kind = t.get("_regardingobjectid_value"), t.get(REG_LN)
    if not rid: continue
    if kind == "opportunity":
        cand.setdefault(rid.lower(), f"{ACTIVITY_LABEL}: {t.get('subject')}")
    elif MS_ENT and kind == MS_ENT and MF.get("opportunity_lookup"):
        m = q("milestones", [G(MS_PK, rid)], MF["opportunity_lookup"], top=1)
        if m and m[0].get(MF["opportunity_lookup"]):
            cand.setdefault(m[0][MF["opportunity_lookup"]].lower(), f"{ACTIVITY_LABEL}: {t.get('subject')}")

if MS_ENT and MF.get("opportunity_lookup"):
    m_name_col = MF.get("name") or "name"
    for m in q("milestones", [G(MF.get("owner_lookup") or "_ownerid_value", ME_ID), {"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}],
               f"{m_name_col},{MF['opportunity_lookup']}", top=1000):
        if m.get(MF["opportunity_lookup"]):
            cand.setdefault(m[MF["opportunity_lookup"]].lower(), f"Milestone you own: {m.get(m_name_col)}")

stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M")
opp_sel = ",".join(dict.fromkeys([OPP_NAME_COL, OPP_NUM_COL, OPP_VAL_COL, OPP_CLOSE_COL, OPP_STAGE_COL, "statecode", OPP_ACCT_COL, OPP_OWNER_COL]))

for oid, why in cand.items():
    if oid in have: continue
    res["checked"] += 1
    try:
        o = q("opportunities", [G("opportunityid", oid)], opp_sel, top=1)
        if not o or o[0].get("statecode") != 0: continue
        o = o[0]
        opp_num = str(o.get(OPP_NUM_COL) or oid[:8]).strip()
        if opp_num in have_num: continue
        a = q("accounts", [G("accountid", o[OPP_ACCT_COL])], ACC_EXT_COL, top=1) if o.get(OPP_ACCT_COL) else []
        ext = str((a[0].get(ACC_EXT_COL) if a else "") or "").strip()
        acct_name = o.get(OPP_ACCT_COL + FV) or ""
        if ext and ext in EXCLUDED_IDS: continue
        acc_ref = by_ext.get(ext)
        if not acc_ref:
            res["not_in_book"].append(f"{o.get(OPP_NAME_COL)} ({acct_name}) – {why}"); continue
        team = []
        if o.get(OPP_OWNER_COL + FV):
            team.append(o[OPP_OWNER_COL + FV])
        if DT_ENT and DF.get("opportunity_lookup") and DF.get("user_lookup"):
            for t in q("dealteams", [G(DF["opportunity_lookup"], oid), {"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}], DF["user_lookup"]):
                n = t.get(DF["user_lookup"] + FV)
                if n and n not in team: team.append(n)
        if ME in team:
            continue
        f = {
            "Title": (o.get(OPP_NAME_COL) or "Untitled")[:255],
            "CrmId": opp_num,
            "Stage": (o.get(OPP_STAGE_COL) or "")[:255] or None,
            "DealValue": o.get(OPP_VAL_COL),
            "CloseDate": fmt(o.get(OPP_CLOSE_COL)),
            "Team": "; ".join(team) or None,
            "AccountRef": acc_ref,
            "CrmGuid": oid,
        }
        f = {k: v for k, v in f.items() if v is not None}
        if DRY:
            res["added"].append(f"{f['Title']} – {why} (dry run)"); continue
        r = sp.CreateListItems(site_url=SITE, items=[{"list_id": L["Opportunities"], "fields": f}], operation_id=f"gap-{oid}")
        x = (r.payload.get("results") or [{}])[0]
        if not x.get("itemId"):
            res["errors"].append(f"{f['Title']}: {x.get('httpStatus')} {x.get('errorMessage') or x.get('category')}"[:200]); continue
        opp_ref = int(x["itemId"]); res["added"].append(f"{f['Title']} – {why}"); have.add(oid)
        if MS_ENT and MF.get("opportunity_lookup"):
            m_name_c = MF.get("name") or "name"
            m_num_c = MF.get("number") or ""
            m_st_c = MF.get("status") or "statuscode"
            m_due_c = MF.get("due_date") or "scheduledend"
            m_wl_c = MF.get("workload") or ""
            m_own_c = MF.get("owner_lookup") or "_ownerid_value"
            m_sel = ",".join(dict.fromkeys([c for c in [m_name_c, m_num_c, m_st_c, m_due_c, m_wl_c, m_own_c, MS_PK] if c]))
            new_ms = []
            for m in q("milestones", [G(MF["opportunity_lookup"], oid)], m_sel, top=50):
                st = STATUS.get(m.get(m_st_c + FV) or m.get(m_st_c) or "")
                num_v = m.get(m_num_c) if m_num_c else (m.get(MS_PK) or "")[:12]
                if not st or st == "Completed" or num_v in ms_have: continue
                owner = m.get(m_own_c + FV) or ""
                wl = ((m.get(m_wl_c + FV) or m.get(m_wl_c) or "") if m_wl_c else "")[:255]
                mine = m.get(m_own_c) == ME_ID
                sig = f"Priority workload owned by {owner or 'no one'}; you're not attached"[:255] if wl.startswith(WL_PREFIXES) and not mine else ""
                mf = {
                    "Title": (m.get(m_name_c) or "Untitled")[:255], "Status": st, "Due": fmt(m.get(m_due_c)),
                    "Workload": wl, "Owners": owner, "AttachSignal": sig, "CrmNumber": num_v,
                    "OpportunityRef": opp_ref, "CrmGuid": m.get(MS_PK),
                }
                new_ms.append({"list_id": L["Milestones"], "fields": {k: v for k, v in mf.items() if v not in (None, "")}})
            if new_ms:
                r2 = sp.CreateListItems(site_url=SITE, items=new_ms, operation_id=f"gapms-{stamp}-{opp_ref}")
                res["milestones_added"] += sum(1 for y in (r2.payload.get("results") or []) if y.get("itemId"))
    except Exception as e:
        res["errors"].append(f"{oid}: {str(e)[:200]}")
set_result(res)
