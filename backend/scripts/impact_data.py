"""Numbers for the weekly impact draft, computed from CRM (read-only) and the app's lists using config/role_rubric.json.
args: {"start": "2026-11-09", "end": "2026-11-14"}   # Monday (inclusive) to Saturday (exclusive); default = this week
Output: the summary as the result, and the full detail in working/impact/impact_<start>.json.
Works with or without CRM access: when CRM is configured, counts high-value activities and milestones from CRM;
otherwise falls back to the app's Activities and Milestones SharePoint lists."""
import collections, datetime, json, os, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args, log
from sp_shim import SP
from dv_shim import DV as dv, FV, PK
from cc_config import (
    CFG, ME, ME_ID, FY_START, SITE_ID, L, MY_BOOK, CRM_ENABLED,
    CRM_SCHEMA, load_json_config, local_now,
)

A = args() or {}
today = local_now().date()
mon = today - datetime.timedelta(days=today.weekday())
W0, W1 = str(A.get("start") or mon.isoformat()), str(A.get("end") or (mon + datetime.timedelta(days=5)).isoformat())

RUBRIC = load_json_config((CFG.get("catalog") or {}).get("rubric_file") or "config/role_rubric.json", default={})
ELIGIBLE_CATS = set(RUBRIC.get("eligible_milestone_categories") or ["POC/Pilot", "PoC/Pilot", "Production"])
COMMITTED_LABELS = set(RUBRIC.get("committed_labels") or ["Committed"])

EXCL_CATS = set(CRM_SCHEMA.get("impact_excluded_categories") or ["Briefing"])
ALL_CATS = [c for c in (CRM_SCHEMA.get("activity_categories") or []) if c not in EXCL_CATS]
CAT_CODES = CRM_SCHEMA.get("task_category_codes") or CRM_SCHEMA.get("task_categories") or {}
CODE_TO_CAT = {v: k for k, v in CAT_CODES.items() if k not in EXCL_CATS}

ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
MS_PK = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
TF = CRM_SCHEMA.get("task_fields") or {}
MF = CRM_SCHEMA.get("milestone_fields") or {}
CAT_COL = TF.get("category") or CRM_SCHEMA.get("task_category_field") or "category"

G = lambda col, v: {"column": col, "operator": "eq", "value": v, "valueType": "guid"}
def q(table, filters, select, top=50, order=None):
    kw = dict(tableName=table, filters=filters, select=select, top=top)
    if order: kw["orderBy"] = order
    return dv.read_query(**kw).payload.get("value") or []

fv = lambda r, k: r.get(k + FV) or r.get(k)
def wk(d): return bool(d) and W0 <= str(d)[:10] < W1
def money(v):
    try: return float(v or 0)
    except Exception: return 0.0

rows = lambda n: [dict(x["fields"], _id=int(x["id"])) for x in SP.ListListItems(site_id=SITE_ID, list_id=L[n]).payload["value"]] if n in L else []
num = lambda v: int(float(v)) if v not in (None, "") else None
ok_acct = {a["_id"] for a in rows("Accounts") if (a.get("Book") or "") == MY_BOOK and not a.get("MergedInto") and (a.get("HandoffStatus") or "") != "Handed off"}
sp_opps = [o for o in rows("Opportunities") if num(o.get("AccountRef")) in ok_acct]
opp_ids = [str(o["CrmGuid"]).lower() for o in sp_opps if o.get("CrmGuid")]

hva, week_tasks, out_ms = [], [], []
if CRM_ENABLED and ME_ID:
    tasks = q("tasks", [G("_ownerid_value", ME_ID), {"column": "createdon", "operator": "ge", "value": FY_START + "T00:00:00Z", "valueType": "datetime"}],
              f"subject,{CAT_COL},statecode,createdon,actualend,scheduledend,_regardingobjectid_value", top=3000, order="createdon desc")
    for t in tasks:
        raw_c = t.get(CAT_COL)
        cat_label = CODE_TO_CAT.get(raw_c) or fv(t, CAT_COL) or ""
        if cat_label and cat_label not in EXCL_CATS and (not ALL_CATS or cat_label in ALL_CATS):
            t["_cat_label"] = cat_label
            hva.append(t)
    week_tasks = [t for t in hva if wk(t.get("createdon")) or wk(t.get("actualend")) or wk(t.get("scheduledend"))]

    task_ms = collections.defaultdict(list)
    for t in hva:
        if t.get("_regardingobjectid_value"):
            task_ms[str(t["_regardingobjectid_value"]).lower()].append(t)
    wk_ids = {t["activityid"] for t in week_tasks}

    if MS_ENT and MF.get("opportunity_lookup") and opp_ids:
        ms_cols = [c for c in [MF.get("name"), MF.get("number"), MF.get("status"), MF.get("commitment"), MF.get("committed_on"),
                               MF.get("monthly_usage"), MF.get("category"), MF.get("due_date"), "createdon", "_createdby_value",
                               MF.get("owner_lookup") or "_ownerid_value", MF["opportunity_lookup"], MF.get("workload"), MS_PK] if c]
        ms_sel = ",".join(dict.fromkeys(ms_cols))
        S0 = [{"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}]
        try:
            dv.prefetch("milestones", MF["opportunity_lookup"], opp_ids, ms_sel, extra=S0, chunk=10)
        except Exception as e:
            log(f"batched milestone read failed: {str(e)[:200]}")
        ms = []
        for oid in opp_ids:
            ms += q("milestones", [G(MF["opportunity_lookup"], oid)] + S0, ms_sel, top=50)
        m_name = MF.get("name") or "name"
        m_num = MF.get("number") or ""
        m_st = MF.get("status") or "statuscode"
        m_com = MF.get("commitment") or ""
        m_com_on = MF.get("committed_on") or ""
        m_use = MF.get("monthly_usage") or ""
        m_cat = MF.get("category") or ""
        m_due = MF.get("due_date") or "scheduledend"
        m_own = MF.get("owner_lookup") or "_ownerid_value"
        m_opp = MF["opportunity_lookup"]
        m_wl = MF.get("workload") or ""
        for m in ms:
            mid = str(m.get(MS_PK) or "").lower()
            out_ms.append({
                "id": mid, "name": m.get(m_name), "number": m.get(m_num) if m_num else mid[:12],
                "status": fv(m, m_st), "commit": fv(m, m_com) if m_com else "",
                "committedOn": str(m.get(m_com_on) or "")[:10] if m_com_on else "",
                "monthly": money(m.get(m_use)) if m_use else 0.0,
                "category": fv(m, m_cat) if m_cat else "", "due": m.get(m_due),
                "created": str(m.get("createdon") or "")[:10],
                "createdByMe": str(m.get("_createdby_value") or "").lower() == ME_ID,
                "ownerMe": str(m.get(m_own) or "").lower() == ME_ID,
                "opp": fv(m, m_opp), "oppId": m.get(m_opp),
                "workload": fv(m, m_wl) if m_wl else "",
                "myActivities": len(task_ms.get(mid, [])),
                "myActivitiesWeek": sum(1 for t in task_ms.get(mid, []) if t["activityid"] in wk_ids),
            })
else:
    # SharePoint-only fallback when CRM is disabled
    for a in rows("Activities"):
        if num(a.get("AccountRef")) not in ok_acct: continue
        cat_label = a.get("TaskCategory") or ""
        if cat_label in EXCL_CATS: continue
        hva.append({"_cat_label": cat_label, "statecode": 1 if a.get("TaskStatus") == "Completed" else 0,
                    "subject": a.get("Title"), "createdon": "", "actualend": "", "scheduledend": a.get("Due") or "",
                    "_regardingobjectid_value": a.get("Regarding")})

elig = [m for m in out_ms if not m["category"] or m["category"] in ELIGIBLE_CATS]
hit = lambda m: bool(m["myActivities"] or m["ownerMe"])
ms_ids = {m["id"] for m in out_ms}
summary = {
    "rubric": RUBRIC.get("rubric_title") or "Solution Engineering Impact Rubric",
    "week": [W0, W1],
    "fy_start": FY_START,
    "fy_activities": len(hva),
    "fy_activities_completed": sum(1 for t in hva if t.get("statecode") == 1),
    "fy_activities_by_cat": collections.Counter(t["_cat_label"] for t in hva).most_common(),
    "fy_activities_at_milestone": sum(1 for t in hva if str(t.get("_regardingobjectid_value") or "").lower() in ms_ids),
    "week_activities": [{"subject": t.get("subject"), "cat": t["_cat_label"], "created": str(t.get("createdon") or "")[:10],
                         "done": str(t.get("actualend") or "")[:10] if t.get("statecode") == 1 else "", "regarding": fv(t, "_regardingobjectid_value")} for t in week_tasks],
    "eligible_milestones": len(elig),
    "eligible_impacted": sum(1 for m in elig if hit(m)),
    "eligible_monthly_total": sum(m["monthly"] for m in elig),
    "eligible_monthly_impacted": sum(m["monthly"] for m in elig if hit(m)),
    "committed_monthly_impacted": sum(m["monthly"] for m in elig if hit(m) and m["commit"] in COMMITTED_LABELS),
    "committed_this_week": [m for m in out_ms if wk(m["committedOn"]) and hit(m)],
    "new_ms_by_me_fy": sum(1 for m in out_ms if m["createdByMe"]),
    "new_ms_by_me_week": [m for m in out_ms if m["createdByMe"] and wk(m["created"])],
    "week_milestones_touched": [m for m in out_ms if m["myActivitiesWeek"]],
    "opportunities_read": len(sp_opps),
    "open_milestones_read": len(out_ms),
    "reads_capped": dv.stats.get("capped"),
}
os.makedirs("working/impact", exist_ok=True)
path = f"working/impact/impact_{W0}.json"
json.dump({"summary": summary, "milestones": out_ms}, open(path, "w", encoding="utf-8"), indent=1, default=str)
set_result({"file": path, **{k: (v if not isinstance(v, list) or len(v) < 15 else v[:15]) for k, v in summary.items()}})
