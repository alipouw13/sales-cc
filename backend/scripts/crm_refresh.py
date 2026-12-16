"""Refresh Account Command Center SharePoint lists from CRM (idempotent upsert).
Supports standard Dynamics 365 Sales out-of-the-box tables as well as custom milestone and deal-team entities
configured via config/crm_schema.json (or crm.schema_overrides in cc_config.json)."""
import json, datetime, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import log, set_result
from dv_shim import DV as dv, FV, PK
from sp_shim import SP as sp
from cc_config import (
    ME, ME_ID, SITE, SITE_ID, L, SHARED_IDS, EXCLUDED_IDS,
    MY_BOOK, CRM_SCHEMA, CRM_LABEL, need_crm_user,
)

need_crm_user()
ACC, OPP, MS = L["Accounts"], L["Opportunities"], L["Milestones"]
STATUS = {"On Track": "On track", "Blocked": "Blocked", "At Risk": "At risk", "Completed": "Completed", "Open": "On track", "In Progress": "On track"}

ENT = CRM_SCHEMA.get("entities") or {}
MS_ENT = ENT.get("milestones") or ""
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
OPP_FALLBACK_CLOSE = OF.get("fallback_close_date") or ""
OPP_STAGE_COL = OF.get("stage") or "stepname"
OPP_STATE_COL = OF.get("state") or "statecode"
OPP_ACCT_COL = OF.get("account_lookup") or "_parentaccountid_value"
OPP_OWNER_COL = OF.get("owner_lookup") or "_ownerid_value"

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

def create(items, op):
    ids = []
    for i in range(0, len(items), 100):
        r = sp.CreateListItems(site_url=SITE, items=items[i:i + 100], operation_id=f"{op}-{i}")
        for x in r.payload["results"]:
            ok = x.get("status") == "created" or (x.get("status") == "skipped" and x.get("category") == "completed")
            ids.append(int(x["itemId"]) if ok and x.get("itemId") else None)
    return ids

stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M")
base_cols = [c for c in [OPP_NAME_COL, OPP_NUM_COL, OPP_VAL_COL, OPP_CLOSE_COL, OPP_STAGE_COL, OPP_STATE_COL, OPP_ACCT_COL, OPP_OWNER_COL] if c]
OPP_SEL = [",".join(([base_cols[0]] + ([OPP_FALLBACK_CLOSE] if OPP_FALLBACK_CLOSE else []) + base_cols[1:])), ",".join(base_cols)]
if OPP_SEL[0] == OPP_SEL[1]:
    OPP_SEL = [OPP_SEL[0]]

def read_opp(oid):
    while True:
        try:
            return rows(dv.read_query(tableName="opportunities", filters=[{"column": "opportunityid", "operator": "eq", "value": oid, "valueType": "guid"}], select=OPP_SEL[0], top=1))
        except Exception as e:
            if len(OPP_SEL) > 1 and OPP_FALLBACK_CLOSE and OPP_FALLBACK_CLOSE.lower() in str(e).lower():
                OPP_SEL.pop(0); continue
            raise

stats = {
    "accounts_created": 0, "opps_created": 0, "opps_updated": 0,
    "ms_created": 0, "ms_updated": 0, "ms_closed_in_crm": 0,
    "ms_marked_cancelled": 0, "ms_completed_in_crm": 0, "errors": 0,
}
newly_flagged = []

# --- current SharePoint state
sp_acc = sp_all(ACC, ["Title", "Book", "ExternalAccountId", "MergedInto", "ConsumptionKey", "HandoffStatus"])
handed_off = {int(a["_id"]) for a in sp_acc if (a.get("HandoffStatus") or "") == "Handed off"}
stats["skipped_handed_off"] = 0
acc_by_name, acc_by_ext = {}, {}
for a in sp_acc:
    if a.get("Book") != MY_BOOK: continue
    tgt = int(float(a["MergedInto"])) if a.get("MergedInto") else int(a["_id"])
    acc_by_name[a["Title"]] = tgt
    ext = a.get("ExternalAccountId")
    if ext and not a.get("MergedInto"):
        ext_s = str(int(float(ext))) if isinstance(ext, (int, float)) else str(ext).strip()
        if ext_s not in SHARED_IDS:
            acc_by_ext.setdefault(ext_s, tgt)

sp_opp = sp_all(OPP, ["Title", "CrmId", "Stage", "DealValue", "CloseDate", "Team", "AccountRef", "CrmGuid"])
opp_by_crm = {o["CrmId"]: o for o in sp_opp if o.get("CrmId")}
sp_ms = sp_all(MS, ["Title", "CrmNumber", "Due", "OpportunityRef", "Owners", "AttachSignal", "Status", "Workload", "CrmGuid"])
ms_by_num = {m["CrmNumber"]: m for m in sp_ms if m.get("CrmNumber")}
ms_unkeyed = {}
for m in sp_ms:
    if not m.get("CrmNumber"):
        ms_unkeyed.setdefault((int(float(m.get("OpportunityRef") or 0)), (m.get("Title") or "").strip(), m.get("Due")), []).append(m)

# --- CRM: discover open opportunities owned by ME_ID, on access teams, or in optional dealteams
opp_ids = {}
_S0 = [{"column": "statecode", "operator": "eq", "value": "0", "valueType": "number"}]

for x in rows(dv.read_query(tableName="opportunities", filters=[{"column": OPP_OWNER_COL, "operator": "eq", "value": ME_ID, "valueType": "guid"}] + _S0, select="opportunityid", top=1000)):
    if x.get("opportunityid"): opp_ids[x["opportunityid"]] = 1

if DT_ENT and DF.get("user_lookup") and DF.get("opportunity_lookup"):
    dt_u, dt_o, dt_d = DF["user_lookup"], DF["opportunity_lookup"], DF.get("date_added") or "createdon"
    _rs = rows(dv.read_query(tableName="dealteams", filters=[{"column": dt_u, "operator": "eq", "value": ME_ID, "valueType": "guid"}] + _S0,
                             select=f"{dt_o},{dt_d}", orderBy=f"{dt_d} desc", top=3000))
    for x in _rs:
        if x.get(dt_o): opp_ids[x[dt_o]] = 1
    if len(_rs) >= 3000:
        stats["capped"] = "more than 3,000 deal-team rows: some opportunities were not read"

try:
    my_tids = [m.get("teamid") for m in rows(dv.read_query(tableName="teammemberships", filters=[{"column": "systemuserid", "operator": "eq", "value": ME_ID, "valueType": "guid"}], select="teamid", top=500)) if m.get("teamid")]
    for i in range(0, len(my_tids), 25):
        for t in rows(dv.read_query(tableName="teams", filters=[{"column": "teamid", "operator": "in", "value": my_tids[i:i + 25], "valueType": "guid"}], select="_regardingobjectid_value", top=500)):
            rid = t.get("_regardingobjectid_value")
            if rid: opp_ids.setdefault(rid, 1)
except Exception:
    pass

ms_pk = PK.get(MS_ENT, MS_ENT + "id") if MS_ENT else ""
ms_sel = ""
if MS_ENT:
    ms_cols = [c for c in [MF.get("name"), MF.get("number"), MF.get("status"), MF.get("due_date"), MF.get("workload"), MF.get("owner_lookup") or "_ownerid_value", ms_pk] if c]
    ms_sel = ",".join(dict.fromkeys(ms_cols))

try:
    dv.prefetch("opportunities", "opportunityid", list(opp_ids), OPP_SEL[0])
    _open = [g for g in opp_ids if (read_opp(g) or [{}])[0].get(OPP_STATE_COL) == 0]
    dv.prefetch("accounts", "accountid", [read_opp(g)[0].get(OPP_ACCT_COL) for g in _open if read_opp(g)], ACC_EXT_COL)
    if DT_ENT and DF.get("opportunity_lookup") and DF.get("user_lookup"):
        dv.prefetch("dealteams", DF["opportunity_lookup"], _open, DF["user_lookup"], extra=_S0, chunk=20)
    if MS_ENT and MF.get("opportunity_lookup"):
        dv.prefetch("milestones", MF["opportunity_lookup"], _open, ms_sel, extra=_S0, chunk=10)
except Exception as e:
    log(f"batched CRM read failed, falling back to per-opportunity reads: {str(e)[:200]}")

for oid in opp_ids:
    try:
        rs = read_opp(oid)
        if not rs or rs[0].get(OPP_STATE_COL) != 0: continue
        o = rs[0]
        acct = o.get(OPP_ACCT_COL + FV)
        opp_num = str(o.get(OPP_NUM_COL) or oid[:8]).strip()
        if not acct or not opp_num: continue
        if acct not in acc_by_name:
            ar = rows(dv.read_query(tableName="accounts", filters=[{"column": "accountid", "operator": "eq", "value": o[OPP_ACCT_COL], "valueType": "guid"}], select=ACC_EXT_COL, top=1)) if o.get(OPP_ACCT_COL) else []
            ext_id = str((ar[0].get(ACC_EXT_COL) if ar else "") or "").strip()
            if ext_id and ext_id in EXCLUDED_IDS:
                stats["skipped_excluded"] = stats.get("skipped_excluded", 0) + 1; continue
            if ext_id and ext_id in acc_by_ext:
                acc_by_name[acct] = acc_by_ext[ext_id]
            elif ext_id in SHARED_IDS:
                rule = SHARED_IDS[ext_id]; keys = [v for k, v in rule.items() if k != "match_word_for_first"]
                key = keys[0] if rule.get("match_word_for_first", "") in acct.lower() else keys[-1]
                hit = [int(a["_id"]) for a in sp_acc if a.get("ConsumptionKey") == key and not a.get("MergedInto")]
                if hit: acc_by_name[acct] = hit[0]
            if acct not in acc_by_name:
                f = {"Title": acct[:255], "Book": MY_BOOK, "SortOrder": len(acc_by_name) + 1}
                if ext_id:
                    f["ExternalAccountId"] = float(ext_id) if ext_id.isdigit() else None
                    f["ConsumptionKey"] = ext_id
                f = {k: v for k, v in f.items() if v is not None}
                nid = create([{"list_id": ACC, "fields": f}], f"acc-{stamp}-{o.get(OPP_ACCT_COL) or opp_num}")[0]
                if nid:
                    acc_by_name[acct] = nid; stats["accounts_created"] += 1
                    if ext_id: acc_by_ext[ext_id] = nid
        if acc_by_name[acct] in handed_off:
            stats["skipped_handed_off"] += 1; continue

        team = []
        opp_owner_name = o.get(OPP_OWNER_COL + FV)
        if opp_owner_name:
            team.append(opp_owner_name)
        if DT_ENT and DF.get("opportunity_lookup") and DF.get("user_lookup"):
            for t in rows(dv.read_query(tableName="dealteams", filters=[{"column": DF["opportunity_lookup"], "operator": "eq", "value": oid, "valueType": "guid"}] + _S0, select=DF["user_lookup"], top=50)):
                n = t.get(DF["user_lookup"] + FV)
                if n and n not in team: team.append(n)

        close_raw = o.get(OPP_CLOSE_COL) or (o.get(OPP_FALLBACK_CLOSE) if OPP_FALLBACK_CLOSE else None)
        want = {
            "Title": (o.get(OPP_NAME_COL) or "Untitled")[:255],
            "Stage": (o.get(OPP_STAGE_COL) or "")[:255] or None,
            "DealValue": o.get(OPP_VAL_COL),
            "CloseDate": fmt(close_raw),
            "Team": "; ".join(team) or None,
            "AccountRef": acc_by_name[acct],
            "CrmGuid": oid,
        }
        cur = opp_by_crm.get(opp_num)
        if cur is None:
            f = {k: v for k, v in want.items() if v is not None}; f["CrmId"] = opp_num
            nid = create([{"list_id": OPP, "fields": f}], f"opp-{stamp}-{opp_num}")[0]
            opp_ref = nid; stats["opps_created"] += 1
        else:
            opp_ref = int(cur["_id"])
            if cur.get("Team") and ME in cur["Team"] and want["Team"] and ME not in want["Team"]:
                want["Team"] += f"; {ME}"
            diff = {k: v for k, v in want.items() if v is not None and str(cur.get(k) if k != "AccountRef" else int(float(cur.get(k) or 0))) != str(v)}
            if "DealValue" in diff and cur.get("DealValue") is not None and float(cur["DealValue"]) == float(want["DealValue"] or 0):
                diff.pop("DealValue")
            _names = lambda t: {x.strip() for x in str(t or "").split(";") if x.strip()}
            if "Team" in diff and _names(cur.get("Team")) == _names(want["Team"]):
                diff.pop("Team")
            if diff:
                sp.UpdateListItem(site_id=SITE_ID, list_id=OPP, item_id=str(cur["_id"]), fields=diff); stats["opps_updated"] += 1
        if not opp_ref or not MS_ENT or not MF.get("opportunity_lookup"):
            continue

        want_opp_title = (o.get(OPP_NAME_COL) or "Untitled")[:255]
        new_ms = []
        m_name_col = MF.get("name") or "name"
        m_num_col = MF.get("number") or ""
        m_st_col = MF.get("status") or "statuscode"
        m_due_col = MF.get("due_date") or "scheduledend"
        m_wl_col = MF.get("workload") or ""
        m_own_col = MF.get("owner_lookup") or "_ownerid_value"

        for m in rows(dv.read_query(tableName="milestones", filters=[{"column": MF["opportunity_lookup"], "operator": "eq", "value": oid, "valueType": "guid"}] + _S0, select=ms_sel, top=50)):
            st = m.get(m_st_col + FV) or m.get(m_st_col) or "On Track"
            title = (m.get(m_name_col) or "Untitled").strip()[:255]
            due = fmt(m.get(m_due_col))
            wl = ((m.get(m_wl_col + FV) or m.get(m_wl_col) or "") if m_wl_col else "")[:255]
            owner = m.get(m_own_col + FV) or ""
            num_val = m.get(m_num_col) if m_num_col else (m.get(ms_pk) or "")[:12]
            cur_m = ms_by_num.get(num_val) if num_val else None
            if cur_m is None:
                cands = ms_unkeyed.get((opp_ref, title, due)) or []
                cur_m = cands.pop(0) if cands else None
            if st not in STATUS:
                if cur_m is not None:
                    stats["ms_closed_in_crm"] += 1
                    if (cur_m.get("Status") or "") != "Cancelled":
                        sp.UpdateListItem(site_id=SITE_ID, list_id=MS, item_id=str(cur_m["_id"]), fields={"Status": "Cancelled", "AttachSignal": ""})
                        stats["ms_marked_cancelled"] += 1
                continue
            owners = owner
            if cur_m is not None and ME in (cur_m.get("Owners") or "") and ME not in owners:
                owners = f"{owners}; {ME}" if owners else ME
            open_ = STATUS[st] != "Completed"
            sig = (f"Priority workload owned by {owner or 'no one'}; you're not attached"[:255]
                   if open_ and wl.startswith(WL_PREFIXES) and ME not in owners else "")
            want_m = {
                "Title": title, "Status": STATUS[st], "Due": due, "Workload": wl, "Owners": owners,
                "AttachSignal": sig, "CrmNumber": num_val, "OpportunityRef": opp_ref, "CrmGuid": m.get(ms_pk),
            }
            if cur_m is None:
                if open_:
                    if sig: newly_flagged.append({"milestone": title, "opportunity": want_opp_title})
                    new_ms.append({"list_id": MS, "fields": {k: v for k, v in want_m.items() if v not in (None, "")}})
            else:
                diff_m = {k: v for k, v in want_m.items() if (cur_m.get(k) or "") != (v or "") and k not in ("OpportunityRef", "Owners", "AttachSignal")}
                if diff_m:
                    sp.UpdateListItem(site_id=SITE_ID, list_id=MS, item_id=str(cur_m["_id"]), fields=diff_m); stats["ms_updated"] += 1
                    if diff_m.get("Status") == "Completed":
                        stats["ms_completed_in_crm"] += 1
        if new_ms:
            stats["ms_created"] += sum(1 for x in create(new_ms, f"ms-{stamp}-{opp_ref}") if x)
    except Exception as e:
        stats["errors"] += 1; log(f"error on opportunity {oid}: {str(e)[:200]}")

try:
    _acct_ok = {int(a["_id"]) for a in sp_acc if a.get("Book") == MY_BOOK and (a.get("HandoffStatus") or "") != "Handed off"}
    _cands = [o for o in sp_opp if o.get("CrmGuid") and int(float(o.get("AccountRef") or 0)) in _acct_ok and not str(o.get("Stage") or "").startswith(f"Closed in {CRM_LABEL}")]
    _known = {str(g).lower() for g in opp_ids}
    dv.prefetch("opportunities", "opportunityid", [o["CrmGuid"] for o in _cands if str(o["CrmGuid"]).lower() not in _known], f"{OPP_NAME_COL},{OPP_STATE_COL}")
    stats["opps_closed_in_crm"] = 0
    for o in _cands:
        r = rows(dv.read_query(tableName="opportunities", filters=[{"column": "opportunityid", "operator": "eq", "value": str(o["CrmGuid"]).lower(), "valueType": "guid"}], select=f"{OPP_NAME_COL},{OPP_STATE_COL}", top=1))
        if r and r[0].get(OPP_STATE_COL) in (1, 2):
            sp.UpdateListItem(site_id=SITE_ID, list_id=OPP, item_id=str(o["_id"]), fields={"Stage": f"Closed in {CRM_LABEL} ({r[0].get(OPP_STATE_COL + FV) or 'closed'})"})
            stats["opps_closed_in_crm"] += 1
except Exception as e:
    stats["errors"] += 1; log(f"closed-opportunity check skipped: {str(e)[:200]}")

if getattr(dv, "stats", {}).get("capped"):
    stats["crm_reads_capped"] = dv.stats["capped"]
stats["opportunities_checked"] = len(opp_ids)
stats["newly_flagged"] = newly_flagged
set_result(stats)
