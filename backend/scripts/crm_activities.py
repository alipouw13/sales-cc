"""Sync the owner's CRM sales/technical activities (since crm.fiscal_year_start) into Activities-6e94e684 (idempotent on CrmActivityId)."""
import json, datetime, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import log, set_result
from dv_shim import DV as dv, FV, LN, PK
from sp_shim import SP as sp
from cc_config import SITE, SITE_ID, L, ME_ID, FY_START, CRM_SCHEMA, need_crm_user

need_crm_user()
OPP, MS, ACT = L["Opportunities"], L["Milestones"], L["Activities"]
ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
MS_PK = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
TF = CRM_SCHEMA.get("task_fields") or {}
MF = CRM_SCHEMA.get("milestone_fields") or {}
OF = CRM_SCHEMA.get("opportunity_fields") or {}

SUBJ_COL = TF.get("subject") or "subject"
DESC_COL = TF.get("description") or "description"
CAT_COL = TF.get("category") or CRM_SCHEMA.get("task_category_field") or "category"
STATE_COL = TF.get("state") or "statecode"
DUE_COL = TF.get("due_date") or "scheduledend"
CREATED_COL = TF.get("created_on") or "createdon"
REG_COL = TF.get("regarding_lookup") or "_regardingobjectid_value"
OWN_COL = TF.get("owner_lookup") or "_ownerid_value"
OPP_NUM_COL = OF.get("number") or "opportunityid"

ACT_CATS = set(CRM_SCHEMA.get("activity_categories") or [
    "Assessment", "RFP/RFI", "Technical Workshop", "Workshop", "Solution Whiteboarding",
    "Architecture Design Session", "Demo", "Deep-Dive Demo", "Rapid Prototyping",
    "PoC/Pilot", "Technical Close/Win Plan", "Blocker Escalation", "Adoption Plan", "Briefing",
])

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

def fmt(d):
    if not d: return None
    try: return datetime.date.fromisoformat(str(d)[:10]).strftime("%b %-d, %Y")
    except Exception: return str(d)[:40]

def sp_all(list_id, fields):
    out, link = [], None
    for _ in range(100):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=SITE_ID, list_id=list_id, fields=fields, top=500)
        for v in r.payload.get("value", []):
            f = dict(v.get("fields", {})); f["_id"] = v.get("id"); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

sp_ms = sp_all(MS, ["CrmNumber", "CrmGuid", "OpportunityRef"])
ms_by_num = {m["CrmNumber"]: m for m in sp_ms if m.get("CrmNumber")}
ms_by_guid = {str(m["CrmGuid"]).lower(): m for m in sp_ms if m.get("CrmGuid")}
sp_opp = sp_all(OPP, ["CrmId", "CrmGuid", "AccountRef"])
opp_by_crm = {o["CrmId"]: o for o in sp_opp if o.get("CrmId")}
opp_by_guid = {str(o["CrmGuid"]).lower(): o for o in sp_opp if o.get("CrmGuid")}
opp_by_sp = {int(o["_id"]): o for o in sp_opp}
existing = {t["CrmActivityId"]: t for t in sp_all(ACT, ["CrmActivityId", "TaskStatus", "CloseRequested", "Title", "Due"]) if t.get("CrmActivityId")}

tasks = rows(dv.read_query(
    tableName="tasks",
    orderBy=f"{CREATED_COL} desc",
    top=3000,
    filters=[
        {"column": OWN_COL, "operator": "eq", "value": ME_ID, "valueType": "guid"},
        {"column": CREATED_COL, "operator": "ge", "value": FY_START + "T00:00:00Z", "valueType": "datetime"},
    ],
    select=f"{SUBJ_COL},{DESC_COL},{CAT_COL},{STATE_COL},{DUE_COL},{REG_COL},{CREATED_COL}",
))
TASKS_CAPPED = len(tasks) >= 3000

try:
    _h = [t for t in tasks if not ACT_CATS or (t.get(CAT_COL + FV) or t.get(CAT_COL)) in ACT_CATS]
    if MS_ENT and MF.get("opportunity_lookup"):
        _ms_ids = [t.get(REG_COL) for t in _h if t.get(REG_COL + LN) == MS_ENT]
        ms_num_c = MF.get("number") or MS_PK
        dv.prefetch("milestones", MS_PK, _ms_ids, f"{ms_num_c},{MF['opportunity_lookup']}")
    _op_ids = [t.get(REG_COL) for t in _h if t.get(REG_COL + LN) == "opportunity"]
    dv.prefetch("opportunities", "opportunityid", _op_ids, OPP_NUM_COL)
except Exception as e:
    log(f"batched CRM look-up failed, falling back to per-task reads: {str(e)[:200]}")

lookup_cache = {}
def regarding_refs(t):
    rid = str(t.get(REG_COL) or "").lower()
    kind = t.get(REG_COL + LN) or ""
    if not rid: return None, None
    key = (kind, rid)
    if key in lookup_cache: return lookup_cache[key]
    ms_row, opp_row = None, None
    if MS_ENT and kind == MS_ENT:
        ms_row = ms_by_guid.get(rid)
        if not ms_row and MF.get("opportunity_lookup"):
            ms_num_c = MF.get("number") or MS_PK
            rs = rows(dv.read_query(tableName="milestones", filters=[{"column": MS_PK, "operator": "eq", "value": rid, "valueType": "guid"}], select=f"{ms_num_c},{MF['opportunity_lookup']}", top=1))
            if rs:
                ms_row = ms_by_num.get(rs[0].get(ms_num_c))
                oid = str(rs[0].get(MF["opportunity_lookup"]) or "").lower()
                opp_row = opp_by_guid.get(oid)
    elif kind == "opportunity" or rid in opp_by_guid:
        opp_row = opp_by_guid.get(rid)
        if not opp_row:
            o = rows(dv.read_query(tableName="opportunities", filters=[{"column": "opportunityid", "operator": "eq", "value": rid, "valueType": "guid"}], select=OPP_NUM_COL, top=1))
            if o:
                opp_row = opp_by_crm.get(o[0].get(OPP_NUM_COL))
    lookup_cache[key] = (ms_row, opp_row)
    return ms_row, opp_row

STATE = {0: "Open", 1: "Completed", 2: "Canceled"}
new_items, updated, skipped_other = [], 0, 0
for t in tasks:
    cat = (t.get(CAT_COL + FV) or t.get(CAT_COL) or "").strip()
    if ACT_CATS and cat not in ACT_CATS:
        # In standard D365 Sales where task.category may be blank, fall back to "Workshop" if subject matches or skip if categories enforced
        if cat:
            skipped_other += 1; continue
        cat = "Workshop"
    ms_row, opp_row = regarding_refs(t)
    opp_ref = int(float(ms_row["OpportunityRef"])) if ms_row and ms_row.get("OpportunityRef") else (int(opp_row["_id"]) if opp_row else None)
    acc_ref = int(float(opp_by_sp[opp_ref]["AccountRef"])) if opp_ref in opp_by_sp and opp_by_sp[opp_ref].get("AccountRef") else None
    want = {
        "Title": (t.get(SUBJ_COL) or "Untitled")[:255],
        "TaskCategory": cat,
        "TaskStatus": STATE.get(t.get(STATE_COL), "Open"),
        "Due": fmt(t.get(DUE_COL)),
        "Details": (t.get(DESC_COL) or "")[:4000] or None,
        "Regarding": (t.get(REG_COL + FV) or "")[:255] or None,
        "CrmActivityId": t["activityid"],
        "MilestoneRef": int(ms_row["_id"]) if ms_row else None,
        "OpportunityRef": opp_ref,
        "AccountRef": acc_ref,
    }
    cur = existing.get(t["activityid"])
    if cur is None:
        new_items.append({"list_id": ACT, "fields": {k: v for k, v in want.items() if v is not None}})
    else:
        diff = {k: v for k, v in want.items() if k in ("Title", "TaskStatus", "Due") and (cur.get(k) or None) != v}
        if want["TaskStatus"] != "Open" and cur.get("CloseRequested"):
            diff["CloseRequested"] = False
        if diff:
            sp.UpdateListItem(site_id=SITE_ID, list_id=ACT, item_id=str(cur["_id"]), fields=diff); updated += 1

created = 0
stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M")
for i in range(0, len(new_items), 100):
    r = sp.CreateListItems(site_url=SITE, items=new_items[i:i + 100], operation_id=f"act-{stamp}-{i}")
    created += sum(1 for x in r.payload["results"] if x.get("status") == "created" or x.get("category") == "completed")

set_result({
    "tasks_capped_at_3000": TASKS_CAPPED,
    "crm_tasks_fy": len(tasks),
    "activities_synced": len(tasks) - skipped_other,
    "other_tasks_skipped": skipped_other,
    "created": created,
    "updated": updated,
    "linked_to_milestone": sum(1 for x in new_items if x["fields"].get("MilestoneRef")),
    "linked_to_account": sum(1 for x in new_items if x["fields"].get("AccountRef")),
})
