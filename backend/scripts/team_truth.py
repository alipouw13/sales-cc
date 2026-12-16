"""Refresh milestone owners and opportunity deal teams from CRM (owner + access teams + optional dealteams table)."""
import json, os, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, log
from dv_shim import DV as dv, FV, PK
from sp_shim import SP as sp
from cc_config import SITE_ID, L, ME, ORG, DEMO_BOOK, CRM_SCHEMA, CRM_LABEL, need_crm_user

need_crm_user()
S = SITE_ID
MSL, OPPL = L["Milestones"], L["Opportunities"]
ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
MS_PK = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
DT_ENT = ENT.get("dealteams") or ""
DF = CRM_SCHEMA.get("dealteam_fields") or {}
OF = CRM_SCHEMA.get("opportunity_fields") or {}
WL_PREFIXES = tuple(CRM_SCHEMA.get("highlight_workload_prefixes") or ["Data:", "AI:", "Cloud:"])

def rows(p):
    p = getattr(p, "payload", p)
    if isinstance(p, list): return p
    if isinstance(p, dict): return p.get("value") or []
    t = str(p); i = t.find("[")
    try: return json.loads(t[i:t.rfind("]") + 1]) if i >= 0 else []
    except Exception: return []

def all_items(lid, fields):
    out, link = [], None
    for _ in range(20):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=S, list_id=lid, fields=fields, top=1000)
        for v in r.payload.get("value", []):
            f = v["fields"]; f["_id"] = int(v.get("id")); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

names = {}
def uname(uid):
    if uid not in names:
        u = rows(dv.read_query(tableName="systemusers", orgName=ORG, filters=[{"column": "systemuserid", "operator": "eq", "value": uid, "valueType": "guid"}], select="fullname", top=1))
        names[uid] = (u[0].get("fullname") if u else None) or uid
    return names[uid]

demo_opps = set()
opps = all_items(OPPL, ["Title", "Team", "CrmGuid", "AccountRef", "JoinRequest"])
demo_acc = {a["_id"] for a in all_items(L["Accounts"], ["Book", "HandoffStatus"]) if (a.get("Book") or "") == DEMO_BOOK or (a.get("HandoffStatus") or "") == "Handed off"}
for o in opps:
    if o.get("AccountRef") is not None and int(float(o["AccountRef"])) in demo_acc: demo_opps.add(o["_id"])

res = {"ms_checked": 0, "ms_updated": [], "now_mine": [], "no_longer_mine": [], "opp_updated": [], "opp_not_mine": []}
_MS = all_items(MSL, ["Title", "Owners", "CrmGuid", "OpportunityRef", "Workload", "Status", "AttachSignal", "AttachRequest", "AttachState"])
for m in [m for m in _MS if (m.get("Status") or "") in ("Completed", "Cancelled")]:
    if (m.get("AttachSignal") or "") and m.get("OpportunityRef") not in demo_opps:
        sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields={"AttachSignal": ""})
_MS = [m for m in _MS if (m.get("Status") or "") not in ("Completed", "Cancelled")]

if MS_ENT:
    try:
        _g = [m["CrmGuid"] for m in _MS if m.get("CrmGuid") and m.get("OpportunityRef") not in demo_opps]
        dv.prefetch("milestones", MS_PK, _g, "_ownerid_value")
        dv.prefetch("teams", "_regardingobjectid_value", _g, "teamid")
        _t = [t["teamid"] for g in _g for t in rows(dv.read_query(tableName="teams", orgName=ORG, filters=[{"column": "_regardingobjectid_value", "operator": "eq", "value": g, "valueType": "guid"}], select="teamid", top=5))]
        dv.prefetch("teammemberships", "teamid", _t, "systemuserid", chunk=20)
        _u = [x["systemuserid"] for t in _t for x in rows(dv.read_query(tableName="teammemberships", orgName=ORG, filters=[{"column": "teamid", "operator": "eq", "value": t, "valueType": "guid"}], select="systemuserid", top=50))]
        dv.prefetch("systemusers", "systemuserid", _u, "fullname")
    except Exception as e:
        log(f"batched milestone team read failed, falling back to per-record reads: {str(e)[:200]}")

    for m in _MS:
        if not m.get("CrmGuid") or m.get("OpportunityRef") in demo_opps: continue
        res["ms_checked"] += 1
        rec = rows(dv.read_query(tableName="milestones", orgName=ORG, filters=[{"column": MS_PK, "operator": "eq", "value": m["CrmGuid"], "valueType": "guid"}], select="_ownerid_value", top=1))
        people = []
        if rec and rec[0].get("_ownerid_value"):
            people.append(rec[0].get("_ownerid_value" + FV) or uname(rec[0]["_ownerid_value"]))
        for t in rows(dv.read_query(tableName="teams", orgName=ORG, filters=[{"column": "_regardingobjectid_value", "operator": "eq", "value": m["CrmGuid"], "valueType": "guid"}], select="teamid", top=5)):
            for mem in rows(dv.read_query(tableName="teammemberships", orgName=ORG, filters=[{"column": "teamid", "operator": "eq", "value": t["teamid"], "valueType": "guid"}], select="systemuserid", top=50)):
                n = uname(mem["systemuserid"])
                if n not in people: people.append(n)
        old = [x.strip() for x in (m.get("Owners") or "").split(";") if x.strip()]
        fields = {}
        if people and sorted(people) != sorted(old):
            fields["Owners"] = "; ".join(people)
        mine = ME in people
        if mine and ME not in old: res["now_mine"].append(m["Title"])
        if not mine and ME in old: res["no_longer_mine"].append(m["Title"])
        wl = m.get("Workload") or ""
        st = m.get("Status") or ""
        owner_name = people[0] if people else "another seller"
        sig = f"Priority workload owned by {owner_name}; you're not attached" if (st != "Completed" and wl.startswith(WL_PREFIXES) and not mine) else ""
        if (m.get("AttachSignal") or "") != sig: fields["AttachSignal"] = sig
        if mine and m.get("AttachRequest") == "Add": fields.update({"AttachRequest": "", "AttachState": f"On the {CRM_LABEL} milestone team"})
        if fields:
            sp.UpdateListItem(site_id=S, list_id=MSL, item_id=str(m["_id"]), fields=fields)
            res["ms_updated"].append(m["Title"])

_S0 = [{"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}]
opp_owner_col = OF.get("owner_lookup") or "_ownerid_value"
for o in opps:
    if not o.get("CrmGuid") or o["_id"] in demo_opps: continue
    team = []
    orec = rows(dv.read_query(tableName="opportunities", orgName=ORG, filters=[{"column": "opportunityid", "operator": "eq", "value": o["CrmGuid"], "valueType": "guid"}], select=opp_owner_col, top=1))
    if orec and orec[0].get(opp_owner_col):
        team.append(orec[0].get(opp_owner_col + FV) or uname(orec[0][opp_owner_col]))
    if DT_ENT and DF.get("opportunity_lookup") and DF.get("user_lookup"):
        dt = rows(dv.read_query(tableName="dealteams", orgName=ORG, filters=[{"column": DF["opportunity_lookup"], "operator": "eq", "value": o["CrmGuid"], "valueType": "guid"}] + _S0, select=DF["user_lookup"], top=50))
        for d in dt:
            uid = d.get(DF["user_lookup"])
            if not uid: continue
            n = d.get(DF["user_lookup"] + FV) or uname(uid)
            if n not in team: team.append(n)
    for t in rows(dv.read_query(tableName="teams", orgName=ORG, filters=[{"column": "_regardingobjectid_value", "operator": "eq", "value": o["CrmGuid"], "valueType": "guid"}], select="teamid", top=5)):
        for mem in rows(dv.read_query(tableName="teammemberships", orgName=ORG, filters=[{"column": "teamid", "operator": "eq", "value": t["teamid"], "valueType": "guid"}], select="systemuserid", top=50)):
            n = uname(mem["systemuserid"])
            if n not in team: team.append(n)
    old = [x.strip() for x in (o.get("Team") or "").split(";") if x.strip()]
    if ME not in team: res["opp_not_mine"].append(o["Title"])
    if team and sorted(team) != sorted(old):
        f = {"Team": "; ".join(team)}
        if ME in team and o.get("JoinRequest") == "Add": f["JoinRequest"] = ""
        sp.UpdateListItem(site_id=S, list_id=OPPL, item_id=str(o["_id"]), fields=f)
        res["opp_updated"].append(o["Title"])

os.makedirs("working/crm", exist_ok=True)
json.dump(res, open("working/crm/team_truth.json", "w", encoding="utf-8"), indent=1)
set_result({k: (len(v) if isinstance(v, list) else v) for k, v in res.items()} | {"now_mine": res["now_mine"], "no_longer_mine": res["no_longer_mine"], "opp_not_mine": res["opp_not_mine"]})
