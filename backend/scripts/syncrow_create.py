import sys, datetime, time; sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import *
A = args() or {}
t = A.get("title", "Scheduled sync")
KEY = str(A.get("key") or datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S"))   # never a shared default
f = {"Title": t, "RequestStatus": "Running", "RunType": "Refresh", "RanAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
rid = None
for a in range(3):
    r = SP.CreateListItems(site_url=SITE, operation_id=f"syncrow-{KEY}-{a}", items=[{"list_id": L["SyncRuns"], "fields": f}])
    x = r.payload["results"][0]
    if x.get("itemId"): rid = int(x["itemId"]); break
    time.sleep(int(x.get("retryAfter") or 60) + 3)
set_result({"row": rid})
