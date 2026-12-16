"""Save the weekly impact draft to ImpactDigests (one row per week in your book; an existing row for that week is updated).
args: {"week_start": "2026-11-09", "msg_file": "working/impact/msg_2026-11-09.txt", "metrics_file": "working/impact/metrics_2026-11-09.txt"}
Never posts or sends anything: the owner reviews the draft and sends it to their manager themselves."""
import datetime, os, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import SITE, SITE_ID, L, MY_BOOK, local_now

A = args() or {}
try:
    ws = datetime.date.fromisoformat(str(A.get("week_start")))
except Exception:
    set_result({"error": 'Pass {"week_start": "YYYY-MM-DD" (the Monday), "msg_file": ..., "metrics_file": ...}'}); raise SystemExit(0)
def read(k):
    p = str(A.get(k) or "")
    return open(p).read().strip() if p and os.path.isfile(p) else ""
msg, met = read("msg_file"), read("metrics_file")
if not msg:
    set_result({"error": "msg_file is missing or empty; nothing saved"}); raise SystemExit(0)
fmt = lambda d: f"{d.strftime('%b')} {d.day}, {d.year}"
we, today = ws + datetime.timedelta(days=4), local_now().date()
title = f"Week of {fmt(ws)}"
fields = {"Title": title, "WeekStart": fmt(ws), "WeekEnd": fmt(we), "Message": msg[:60000], "Metrics": met[:8000], "DraftedOn": fmt(today), "Book": MY_BOOK}
rows = SP.ListListItems(site_id=SITE_ID, list_id=L["ImpactDigests"]).payload["value"]
cur = next((x for x in rows if (x["fields"].get("Title") == title or x["fields"].get("WeekStart") == fmt(ws)) and (x["fields"].get("Book") or MY_BOOK) == MY_BOOK), None)
if cur:
    SP.UpdateListItem(site_id=SITE_ID, list_id=L["ImpactDigests"], item_id=str(cur["id"]), fields={k: v for k, v in fields.items() if k != "Title"})
    set_result({"saved": "updated", "row": int(cur["id"]), "title": title, "chars": len(msg)})
else:
    r = SP.CreateListItems(site_url=SITE, operation_id=f"impact-{ws.isoformat()}", items=[{"list_id": L["ImpactDigests"], "fields": fields}])
    x = (r.payload.get("results") or [{}])[0]
    set_result({"saved": "created" if x.get("itemId") else "FAILED", "row": x.get("itemId"), "title": title, "chars": len(msg), "detail": None if x.get("itemId") else str(x)[:200]})
