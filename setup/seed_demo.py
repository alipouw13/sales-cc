"""Load the fictional demo dataset (Contoso Insurance, Woodgrove Bank, Fabrikam Capital) into your lists, in the
"Customer demo" book, so you can demo the app to customers without showing real data. Safe to run once; it skips
if demo accounts already exist. args: none. Run after provision_lists.py."""
import json, sys, time
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args
from cc_config import SITE, SITE_ID, L, ME, DEMO_BOOK
from sp_shim import SP

REPO = (args() or {}).get("repo_dir") or ("working/account-command-center" if __import__("os").path.exists("working/account-command-center") else "working/se-command-center")
data = json.loads(open(f"{REPO}/demo/demo_data.json", encoding="utf-8").read().replace("{{OWNER_NAME}}", json.dumps(ME)[1:-1]))
existing = [x["fields"] for x in SP.ListListItems(site_id=SITE_ID, list_id=L["Accounts"]).payload["value"]]
if any(r.get("Book") == DEMO_BOOK for r in existing):
    set_result({"skipped": "demo accounts already exist"}); raise SystemExit(0)
RUN = str(int(time.time()))   # each seeding run gets its own operation ids, so a re-seed after a clean-up is never answered from an old run

REF = {"AccountRef": "Accounts", "MergedInto": "Accounts", "OpportunityRef": "Opportunities", "MilestoneRef": "Milestones",
       "PersonRef": "People", "FromRef": "People", "ToRef": "People", "ReportsToRef": "People", "CallRef": "Notes",
       "TaskRef": "Activities", "FollowUpRef": "FollowUps", "PrepRef": "MeetingPrep", "CalendarRef": "Calendar"}
ORDER = ["Accounts", "Opportunities", "Milestones", "People", "OppRoles", "InfluenceLinks", "Stakeholders", "Activities", "Notes",
         "FollowUps", "Suggestions", "Consumption", "ServiceUsage", "Spikes", "UsagePillars", "MilestoneComments", "Calendar", "MeetingPrep", "ImpactDigests"]
idmap = {k: {} for k in ORDER}
later = []  # (list, new id, field, old ref) for refs to rows created afterwards
counts = {}
def num(v):
    try: return int(float(v))
    except Exception: return None
for key in ORDER:
    rows = data.get(key) or []
    if not rows: continue
    items = []
    for r in rows:
        f = {}
        for k, v in r.items():
            if k == "_id": continue
            if k in REF:
                tgt = REF[k]; old = num(v)
                if old in idmap[tgt]: f[k] = idmap[tgt][old]
                elif old is not None: f["_pending_" + k] = old
                continue
            if isinstance(v, str) and v in ("True", "False"): v = (v == "True")
            f[k] = v
        items.append(f)
    pend = [{k[9:]: v for k, v in f.items() if k.startswith("_pending_")} for f in items]
    clean = [{k: v for k, v in f.items() if not k.startswith("_pending_")} for f in items]
    made = 0
    for i in range(0, len(clean), 50):   # 50 rows per call
        res = SP.CreateListItems(site_url=SITE, operation_id=f"demo-seed-{RUN}-{key}-{i}",
                items=[{"list_id": L[key], "fields": f} for f in clean[i:i + 50]]).payload
        for r, x, p in zip(rows[i:i + 50], res.get("results", []), pend[i:i + 50]):
            if x.get("itemId"):
                made += 1
                idmap[key][r["_id"]] = int(x["itemId"])
                for fld, old in p.items(): later.append((key, int(x["itemId"]), fld, old))
    counts[key] = made
    if made < len(clean): counts[key + "_not_created"] = len(clean) - made
fixed = 0
for key, nid, fld, old in later:
    new = idmap[REF[fld]].get(old)
    if new:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L[key], item_id=str(nid), fields={fld: new}); fixed += 1
set_result({"created": counts, "late_links_fixed": fixed})
