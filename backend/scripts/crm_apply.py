"""Confirm owner-approved changes in CRM and list remaining items in working/crm/todo.json (and CRM Queue).
CRM stays read-only by default: approved tasks, milestone comments, and team joins are listed with exact text
and an Open in CRM link, then confirmed automatically once completed in CRM."""
import atexit, datetime, json, os, re, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args
from dv_shim import DV as dv, PK
from sp_shim import SP as sp
from cc_config import (
    CFG, CRM_CFG, CRM_SCHEMA, CRM_LABEL, ACTIVITY_LABEL, OWNER, ME, ME_ID, ORG,
    SITE, SITE_ID, L, DEMO_BOOK, TEAM_TEMPLATE, crm_link, local_now, need_crm_user,
)
from guard import num, is_guid, created_by_owner, touched_only_by_owner, who

if not str((args() or {}).get("row") or "").strip().isdigit():
    set_result({"error": 'Pass {"row": <SyncRuns item ID>} (create one with syncrow_create.py).'}); raise SystemExit
ROW = str(int(args()["row"]))

S = SITE_ID
T, SG, RUNS = L["Activities"], L["Suggestions"], L["SyncRuns"]
ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
MS_PK = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
DT_ENT = ENT.get("dealteams") or ""
DT_PK = PK.get(DT_ENT, DT_ENT + "id") if DT_ENT else ""
TF = CRM_SCHEMA.get("task_fields") or {}
DF = CRM_SCHEMA.get("dealteam_fields") or {}
CAT_COL = TF.get("category") or CRM_SCHEMA.get("task_category_field") or "category"
CAT_CODES = CRM_SCHEMA.get("task_category_codes") or CRM_SCHEMA.get("task_categories") or {}

INITIALS = (OWNER.get("initials") or "".join(w[0] for w in ME.split() if w[:1].isalpha())).upper() or "SE"
MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
today = local_now().date()
TODAY_S = f"{today.strftime('%b')} {today.day}, {today.year}"

def all_items(lid, fields):
    out, link = [], None
    for _ in range(20):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=S, list_id=lid, fields=fields, top=1000)
        for v in r.payload.get("value", []):
            f = v["fields"]; f["_id"] = int(v.get("id")); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

def rows(p):
    p = getattr(p, "payload", p)
    if isinstance(p, list): return p
    if isinstance(p, dict): return p.get("value") or []
    t = str(p); i = t.find("[")
    try: return json.loads(t[i:t.rfind("]") + 1]) if i >= 0 else []
    except Exception: return []

_accts = all_items(L["Accounts"], ["Book", "HandoffStatus"])
_demo_ids = {a["_id"] for a in _accts if (a.get("Book") or "") == DEMO_BOOK}
_off_ids = {a["_id"] for a in _accts if (a.get("HandoffStatus") or "") == "Handed off"}
class _Refs:
    def __contains__(self, v): return num(v) in _demo_ids or num(v) in _off_ids
demo = _Refs()

untrusted = []
_run = next((r for r in all_items(RUNS, ["Title", "RequestStatus"]) if str(r["_id"]) == ROW), None)
if _run is None:
    set_result({"error": f"SyncRuns row {ROW} not found"}); raise SystemExit
if not created_by_owner(_run):
    sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=ROW, fields={"RequestStatus": "Failed", "Summary": f"Ignored: this sync request was not created by the owner ({who(_run)})."[:250]})
    set_result({"error": "sync request not created by the owner", "row": ROW}); raise SystemExit
sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=ROW, fields={"RequestStatus": "Running"})

_state = {"done": False, "err": None}
_old_hook = sys.excepthook
def _hook(t, v, tb):
    _state["err"] = f"{t.__name__}: {str(v)[:200]}"; _old_hook(t, v, tb)
sys.excepthook = _hook

@atexit.register
def _mark_failed():
    if _state["done"]: return
    try:
        sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=ROW, fields={
            "RequestStatus": "Failed",
            "RanAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "Summary": "The sync stopped part-way" + (f" ({_state['err']})" if _state["err"] else "") + ". Nothing is lost: approved items stay waiting and the next sync retries them.",
        })
    except Exception:
        pass

need_crm_user()
try:
    dv.read_query(tableName="tasks", orgName=ORG, filters=[{"column": "_ownerid_value", "operator": "eq", "value": ME_ID, "valueType": "guid"}], select="activityid", top=1)
except Exception as e:
    err = str(e)[:300]
    summary = f"{CRM_LABEL} tools unavailable in this session, nothing was written. Approved items stay waiting and are retried at the next sync. Exact error: {err}"
    sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=ROW, fields={
        "Title": args().get("title", "Manual sync"), "RunType": "Refresh", "RequestStatus": "Failed",
        "RanAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "Summary": summary,
    })
    _state["done"] = True
    alert = None
    try:
        st_p = "working/crm/alert_state.json"; day_s = datetime.datetime.now().strftime("%Y-%m-%d")
        st = json.load(open(st_p)) if os.path.exists(st_p) else {}
        if st.get("last_alert") != day_s:
            os.makedirs("working/crm", exist_ok=True)
            open("working/crm/alert.md", "w", encoding="utf-8").write(
                f"**The Command Center could not read {CRM_LABEL} today.**\n\n"
                "- Approved items are safe: they stay waiting and are re-checked at the next sync.\n"
                f"- Nothing was changed in {CRM_LABEL} or in the app.\n- What failed: " + err.replace("\n", " ")[:250] + "\n\n"
                f"If this keeps happening, check that your business-data access to {ORG or CRM_LABEL} is still connected.\n"
            )
            st["last_alert"] = day_s; json.dump(st, open(st_p, "w")); alert = "working/crm/alert.md"
    except Exception:
        pass
    set_result({"summary": summary, "crm_unavailable": True, "alert_owner_md": alert, "closed": [], "created": [], "already": [], "comments": [], "failed": [], "attached": [], "joined": [], "waiting": []})
    raise SystemExit

WRITE = bool(getattr(dv, "can_write", False))
res_todo = []
def _norm(x): return re.sub(r"\s+", " ", (x or "")).strip().lower()
def _set(lid, item, fields, cur=None):
    if cur is not None and all((cur.get(k) or "") == (v or "") for k, v in fields.items()): return
    sp.UpdateListItem(site_id=S, list_id=lid, item_id=str(item), fields=fields)

ms_items = {m["_id"]: m for m in all_items(L["Milestones"], ["Title", "CrmGuid"])}
opp_items = {o["_id"]: o for o in all_items(L["Opportunities"], ["Title", "CrmGuid"])}
res = {"closed": [], "created": [], "already": [], "comments": [], "failed": []}

# a) closes
for t in all_items(T, ["Title", "CloseRequested", "TaskStatus", "CrmActivityId", "AccountRef"]):
    if not t.get("CloseRequested") or t.get("TaskStatus") != "Open" or t.get("AccountRef") in demo or not is_guid(t.get("CrmActivityId")):
        continue
    if not touched_only_by_owner(t):
        untrusted.append(f"close task: {t.get('Title')} ({who(t)})"); continue
    try:
        if WRITE:
            dv.update_record(tableName="tasks", recordId=t["CrmActivityId"], orgName=ORG, data={"statecode": 1, "statuscode": 5})
        back = rows(dv.read_query(tableName="tasks", orgName=ORG, filters=[{"column": "activityid", "operator": "eq", "value": t["CrmActivityId"], "valueType": "guid"}], select="statecode", top=1))
        if not WRITE and back and back[0].get("statecode") == 2:
            sp.UpdateListItem(site_id=S, list_id=T, item_id=str(t["_id"]), fields={"TaskStatus": "Canceled", "CloseRequested": False})
            res["closed"].append(t["Title"]); continue
        if not WRITE and not (back and back[0].get("statecode") == 1):
            res_todo.append({
                "kind": f"Mark {ACTIVITY_LABEL} item complete", "title": t["Title"],
                "do": f"Open the task in {CRM_LABEL} and choose Mark Complete.", "text": "",
                "link": crm_link("task", t["CrmActivityId"]),
                "crm": {"op": "complete_task", "task_id": t["CrmActivityId"]},
            })
            continue
        if back and back[0].get("statecode") == 1:
            sp.UpdateListItem(site_id=S, list_id=T, item_id=str(t["_id"]), fields={"TaskStatus": "Completed", "CloseRequested": False})
            res["closed"].append(t["Title"])
        else:
            res["failed"].append(["close", t["Title"], "not completed on read-back"])
    except Exception as e:
        res["failed"].append(["close", t["Title"], str(e)[:200]])

# b, c) suggestions
SUGS = all_items(SG, ["Title", "Kind", "SuggestionStatus", "Body", "Due", "SuggestedOn", "TaskCategory", "MilestoneRef", "OpportunityRef", "AccountRef", "CrmEntity", "CrmGuid", "CallRef", "Evidence", "Result"])
res["held"] = []
claimed = {str(x.get("CrmGuid") or "").lower() for x in SUGS if x.get("CrmEntity") == "task" and x.get("SuggestionStatus") == "Applied" and x.get("CrmGuid")}
_cal = None

def cancelled_session(sg):
    global _cal
    lines = [re.match(r"Calendar:\s*(.*),\s*(\d{4}-\d{2}-\d{2})\s*$", ln.strip()) for ln in (sg.get("Evidence") or "").splitlines()]
    lines = [m for m in lines if m]
    if not lines: return None
    if _cal is None: _cal = all_items(L["Calendar"], ["Title", "DayKey", "IsCancelled"])
    for m in lines:
        parts, day = m.group(1).split(" - "), m.group(2)
        cands = {" - ".join(parts[:i]).strip().lower() for i in range(1, len(parts))} or {m.group(1).strip().lower()}
        hits = [c for c in _cal if (c.get("DayKey") or "") == day and (c.get("Title") or "").strip().lower() in cands]
        if hits and all(str(c.get("IsCancelled")).lower() in ("true", "1", "yes") for c in hits):
            return f"{hits[0].get('Title')} on {day}"
    return None

for s in SUGS:
    if s.get("SuggestionStatus") != "Approved" or s.get("AccountRef") in demo: continue
    if not touched_only_by_owner(s):
        untrusted.append(f"suggestion: {s.get('Title')} ({who(s)})"); continue
    is_act = (s.get("Kind") or "") == "Activity"
    confirmed = (s.get("Result") or "").startswith("Confirmed by you")
    if is_act and not confirmed:
        held = cancelled_session(s)
        if held:
            note = f"Held: the session '{held}' was cancelled on your calendar after you approved this. Choose Create anyway or Dismiss in the app."
            if (s.get("Result") or "") != note:
                sp.UpdateListItem(site_id=S, list_id=SG, item_id=str(s["_id"]), fields={"Result": note[:255]})
            res["held"].append(s["Title"]); continue
    try:
        ms_guid = (ms_items.get(int(s["MilestoneRef"])) or {}).get("CrmGuid") if s.get("MilestoneRef") else None
        if not ms_guid and MS_ENT and s.get("CrmEntity") == MS_ENT:
            ms_guid = s.get("CrmGuid")
        opp_guid = (opp_items.get(int(s["OpportunityRef"])) or {}).get("CrmGuid") if s.get("OpportunityRef") else None
        if not opp_guid and s.get("CrmEntity") == "opportunity":
            opp_guid = s.get("CrmGuid")
        if is_act:
            subj = s["Title"][:200]
            reg = (MS_ENT, ms_guid) if (MS_ENT and ms_guid) else ("opportunity", opp_guid)
            if not reg[1]:
                raise Exception(f"no linked milestone or opportunity in {CRM_LABEL}")
            due0 = datetime.datetime.strptime(s["Due"], "%b %d, %Y").date() if s.get("Due") else today
            try: sug0 = datetime.datetime.strptime(s.get("SuggestedOn") or "", "%b %d, %Y").date()
            except Exception: sug0 = due0 - datetime.timedelta(days=21)
            on = rows(dv.read_query(tableName="tasks", orgName=ORG, filters=[{"column": "_regardingobjectid_value", "operator": "eq", "value": reg[1], "valueType": "guid"}], select=f"activityid,subject,{CAT_COL},createdon,_ownerid_value", top=200))
            on = [x for x in on if str(x.get("activityid") or "").lower() not in claimed]
            cat_want = CAT_CODES.get(s.get("TaskCategory") or "", s.get("TaskCategory") or "")
            existing = [x for x in on if _norm(x.get("subject")) == _norm(subj)] or [
                x for x in on
                if str(x.get(CAT_COL) or "").lower() == str(cat_want).lower()
                and str(x.get("_ownerid_value") or "").lower() == ME_ID.lower()
                and (x.get("createdon") or "")[:10] >= sug0.isoformat()
            ]
            if not existing:
                what = f"New task on the {'milestone' if reg[0] != 'opportunity' else 'opportunity'}: Subject \"{subj}\", Category {s.get('TaskCategory') or 'Demo'}, Due {MON[due0.month-1]} {due0.day}, {due0.year}."
                res_todo.append({
                    "kind": f"Create {ACTIVITY_LABEL} item", "title": subj, "do": what,
                    "text": (s.get("Body") or "")[:1500], "link": crm_link(reg[0], reg[1]),
                    "crm": {"op": "create_task", ("milestone_id" if reg[0] != "opportunity" else "opportunity_id"): reg[1], "subject": subj, "category": s.get("TaskCategory") or "Demo", "due_date": due0.isoformat(), "description": (s.get("Body") or "")[:1500]},
                })
                _set(SG, s["_id"], {"Result": (("Confirmed by you. " if confirmed else "") + f"Waiting for you in {CRM_LABEL}: create this task there (details in today's email); the app confirms it at the next sync")[:255]}, s)
                continue
            aid = existing[0]["activityid"]
            claimed.add(str(aid).lower())
            res["already"].append(subj)
            sp.UpdateListItem(site_id=S, list_id=SG, item_id=str(s["_id"]), fields={"SuggestionStatus": "Applied", "Result": f"Confirmed in {CRM_LABEL}", "CrmEntity": "task", "CrmGuid": aid})
        else:
            target_ent, target_guid = (MS_ENT, ms_guid) if (MS_ENT and ms_guid) else ("opportunity", opp_guid)
            if not target_guid:
                raise Exception(f"no linked record in {CRM_LABEL}")
            body = (s.get("Body") or "").strip()
            mm = re.match(r"^(\d{1,2})/(\d{1,2}):\s*", body)
            if mm:
                d_, m_ = int(mm.group(2)), int(mm.group(1)); body = body[mm.end():]
            else:
                d_, m_ = today.day, today.month
            line = body if re.match(r"^[A-Z]{1,4} - \d{1,2}/[A-Z][a-z]{2} - ", body) else f"{INITIALS} - {d_}/{MON[m_-1]} - {body}"
            res_todo.append({
                "kind": "Add milestone/deal comment", "title": s["Title"],
                "do": f"Open the record in {CRM_LABEL} and paste this comment:", "text": line,
                "link": crm_link(target_ent, target_guid),
                "crm": {"op": "add_milestone_comment", "record_id": target_guid, "entity": target_ent, "comment": line},
            })
            _set(SG, s["_id"], {"Result": f"Waiting for you in {CRM_LABEL}: paste this comment there (text in today's email)"[:255]}, s)
    except Exception as e:
        msg = str(e)[:220]
        res["failed"].append([s.get("Kind"), s["Title"], msg])
        try: sp.UpdateListItem(site_id=S, list_id=SG, item_id=str(s["_id"]), fields={"SuggestionStatus": "Failed", "Result": f"{CRM_LABEL} check failed: " + msg[:180]})
        except Exception: pass

# d) milestone team (Attach me / Remove me) and deal team (Join) requests
TEMPLATE = TEAM_TEMPLATE
MSL = L["Milestones"]; OPPL = L["Opportunities"]
res["attached"], res["detached"], res["joined"], res["waiting"] = [], [], [], []
pp_conn = None
if CRM_CFG.get("allow_team_writes") is True and is_guid(TEMPLATE) and MS_ENT:
    try:
        lc = tools.powerplatform.ListConnections(connector_id="shared_dataverseenvironment").payload
        for c in (lc.get("connections") or []):
            if c.get("usable"): pp_conn = c["connection_id"]; break
    except Exception:
        pp_conn = None

def is_member(rec_guid):
    for t in rows(dv.read_query(tableName="teams", orgName=ORG, filters=[{"column": "_regardingobjectid_value", "operator": "eq", "value": rec_guid, "valueType": "guid"}], select="teamid", top=5)):
        if rows(dv.read_query(tableName="teammemberships", orgName=ORG, filters=[{"column": "teamid", "operator": "eq", "value": t["teamid"], "valueType": "guid"}, {"column": "systemuserid", "operator": "eq", "value": ME_ID, "valueType": "guid"}], select="systemuserid", top=1)):
            return True
    return False

_opp_acct = {o["_id"]: o.get("AccountRef") for o in all_items(OPPL, ["AccountRef"])}
for m in all_items(MSL, ["Title", "Owners", "CrmGuid", "AttachRequest", "OpportunityRef"]):
    req = m.get("AttachRequest")
    if req not in ("Add", "Remove") or not is_guid(m.get("CrmGuid")): continue
    if _opp_acct.get(num(m.get("OpportunityRef"))) in demo: continue
    if not touched_only_by_owner(m):
        untrusted.append(f"milestone team: {m.get('Title')} ({who(m)})"); continue
    owners = [o.strip() for o in (m.get("Owners") or "").split(";") if o.strip()]
    try:
        member = is_member(m["CrmGuid"])
        if (req == "Add" and not member) or (req == "Remove" and member):
            if not pp_conn or not MS_ENT:
                sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields={"AttachState": ("Add yourself to" if req == "Add" else "Remove yourself from") + f" the milestone team in {CRM_LABEL}; the app confirms it at the next sync"})
                res["waiting"].append(m["Title"])
                res_todo.append({
                    "kind": "Join milestone team" if req == "Add" else "Leave milestone team", "title": m["Title"],
                    "do": (f"Open the milestone in {CRM_LABEL} and add yourself to the team." if req == "Add" else f"Open the milestone in {CRM_LABEL} and remove yourself from the team."),
                    "text": "", "link": crm_link(MS_ENT or "opportunity", m["CrmGuid"]),
                    "crm": {"op": "join_milestone_team" if req == "Add" else "leave_milestone_team", "milestone_id": m["CrmGuid"]},
                })
                continue
            body = {"Record": {"@odata.type": f"Microsoft.Dynamics.CRM.{MS_ENT}", MS_PK: m["CrmGuid"]},
                    "TeamTemplate": {"@odata.type": "Microsoft.Dynamics.CRM.teamtemplate", "teamtemplateid": TEMPLATE}}
            tools.powerplatform.InvokeConnectorOperation(connector_id="shared_dataverseenvironment", connection_id=pp_conn, operation_id="PerformBoundAction",
                params={"entityName": "systemusers", "recordId": ME_ID, "actionName": "AddUserToRecordTeam" if req == "Add" else "RemoveUserFromRecordTeam", **body})
            member = is_member(m["CrmGuid"])
        if req == "Add" and member:
            sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields={"Owners": "; ".join(owners + ([ME] if ME not in owners else [])), "AttachRequest": "", "AttachState": f"On the {CRM_LABEL} milestone team since {TODAY_S}"})
            res["attached"].append(m["Title"])
        elif req == "Remove" and not member:
            sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields={"Owners": "; ".join(o for o in owners if o != ME), "AttachRequest": "", "AttachState": ""})
            res["detached"].append(m["Title"])
        else:
            raise Exception(f"{CRM_LABEL} did not show the change on read-back")
    except Exception as e:
        sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields={"AttachState": f"{CRM_LABEL} refused: " + str(e)[:150]})
        res["failed"].append(["milestone team", m["Title"], str(e)[:200]])

for o in all_items(OPPL, ["Title", "Team", "CrmGuid", "JoinRequest", "AccountRef"]):
    if o.get("JoinRequest") != "Add" or not is_guid(o.get("CrmGuid")) or o.get("AccountRef") in demo: continue
    if not touched_only_by_owner(o):
        untrusted.append(f"deal team: {o.get('Title')} ({who(o)})"); continue
    try:
        on_team = is_member(o["CrmGuid"])
        if not on_team and DT_ENT and DF.get("opportunity_lookup") and DF.get("user_lookup"):
            q = [{"column": DF["opportunity_lookup"], "operator": "eq", "value": o["CrmGuid"], "valueType": "guid"},
                 {"column": DF["user_lookup"], "operator": "eq", "value": ME_ID, "valueType": "guid"},
                 {"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}]
            on_team = bool(rows(dv.read_query(tableName="dealteams", orgName=ORG, filters=q, select=DT_PK, top=1)))
        if not on_team:
            res["waiting"].append(o["Title"])
            res_todo.append({
                "kind": "Join deal team", "title": o["Title"],
                "do": f"Open the opportunity in {CRM_LABEL} and add yourself to the Deal Team.",
                "text": "", "link": crm_link("opportunity", o["CrmGuid"]),
                "crm": {"op": "join_deal_team", "opportunity_id": o["CrmGuid"]},
            })
            continue
        team = [t.strip() for t in (o.get("Team") or "").split(";") if t.strip()]
        sp.UpdateListItem(site_id=S, list_id=OPPL, item_id=str(o["_id"]), fields={"Team": "; ".join(team + ([ME] if ME not in team else [])), "JoinRequest": ""})
        res["joined"].append(o["Title"])
    except Exception as e:
        res["failed"].append(["deal team", o["Title"], str(e)[:200]])

res["todo"] = res_todo
res["untrusted"] = untrusted
summary_todo = (f"{len(res_todo)} waiting for you to make in {CRM_LABEL}; " if res_todo else "")
try:
    os.makedirs("working/crm", exist_ok=True)
    json.dump({"at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "todo": res_todo}, open("working/crm/todo.json", "w", encoding="utf-8"), indent=1)
except Exception:
    pass
try:
    from crm_queue_publish import publish as _pub
    res["queue_published"] = _pub(res_todo)
except Exception as e:
    res["queue_published"] = {"error": str(e)[:200]}

parts = [
    res["closed"] and f"{len(res['closed'])} closed",
    res["created"] and f"{len(res['created'])} created",
    res["comments"] and f"{len(res['comments'])} comments",
    res["already"] and f"{len(res['already'])} already in {CRM_LABEL}",
    res["attached"] and f"{len(res['attached'])} milestone teams joined",
    res["joined"] and f"{len(res['joined'])} deal teams joined",
    res["held"] and f"{len(res['held'])} held",
    res["failed"] and f"{len(res['failed'])} failed",
]
summary = summary_todo + (", ".join(p for p in parts if p) or f"Nothing new to confirm in {CRM_LABEL}")
if untrusted:
    summary += f" ({len(untrusted)} untrusted item(s) ignored)"

# Close any other waiting SyncRuns rows created by the owner so nothing stays queued
for other in all_items(RUNS, ["RequestStatus"]):
    if str(other["_id"]) != ROW and (other.get("RequestStatus") or "") in ("Requested", "Running") and created_by_owner(other):
        try:
            sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=str(other["_id"]), fields={"RequestStatus": "Done", "Summary": f"Covered by sync #{ROW}."})
        except Exception:
            pass

sp.UpdateListItem(site_id=S, list_id=RUNS, item_id=ROW, fields={
    "Title": args().get("title", "Scheduled sync"),
    "RunType": "Refresh",
    "RequestStatus": "Failed" if res["failed"] and not any((res["closed"], res["created"], res["already"])) else "Done",
    "RanAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "Summary": summary[:1900],
})
_state["done"] = True
res["summary"] = summary
set_result(res)
