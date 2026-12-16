"""One read of each list a run needs, saved as JSON under working/eod/<tag>/ so later steps in the same run work from
files instead of re-reading SharePoint (which is throttled per user).
args: {"tag": "2026-11-16pm"} (default: today's date in the owner's time zone plus am/pm), optional {"lists": ["Notes", ...]}"""
import json, os, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import SITE_ID, L, local_now

A = args() or {}
n = local_now()
tag = "".join(c for c in str(A.get("tag") or f"{n.date().isoformat()}{'am' if n.hour < 12 else 'pm'}") if c.isalnum() or c in "-_")[:40] or "run"
names = A.get("lists") or ["ReplyRequests", "PrepRequests", "HandoffRequests", "SyncRuns", "Calendar", "Notes", "FollowUps", "Activities", "Suggestions",
                           "MeetingPrep", "People", "Accounts", "Milestones", "Opportunities"]
d = f"working/eod/{tag}"; os.makedirs(d, exist_ok=True)
counts, errs = {}, {}
for name in names:
    if name not in L: errs[name] = "not in settings"; continue
    try:
        rows = []
        for x in SP.ListListItems(site_id=SITE_ID, list_id=L[name]).payload["value"]:
            f = dict(x["fields"]); f["_id"] = int(x["id"]); rows.append(f)
        json.dump(rows, open(f"{d}/{name}.json", "w"), default=str)
        counts[name] = len(rows)
    except Exception as e:
        errs[name] = str(e)[:300]
set_result({"dir": d, "counts": counts, "errors": errs, "stats": SP.stats})
