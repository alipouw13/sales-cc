"""Save a grounded Ask Account Brain answer (with [S#] and [W#] citations, freshness and confidence) back to its
PrepRequests row. Read-only on everything except that single PrepRequests row; never sends email or touches CRM.
args: {"row": <PrepRequests item ID>, "file": "working/brain/ans_<ID>.json"}
File shape: {"confidence": "High"|"Medium"|"Low", "answer": "<markdown citing [S1], [W1]...>",
             "sources": [{"ref": "S1"|"W1", "origin": "app"|"workiq", "kind": "...", "title": "...",
                          "text": "...", "quote": "...", "date": "...", "freshness": "Current"|"Older"|"Historical",
                          "confidence": "High"|"Medium"|"Low", "url": "https://..."}]}"""
import json, re, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import SITE_ID, L, local_now
from guard import created_by_owner, who

A = args() or {}
try:
    ROW = int(float(A.get("row")))
except Exception:
    set_result({"error": 'Pass {"row": <PrepRequests item ID>, "file": "working/brain/ans_<ID>.json"}'}); raise SystemExit

rows = SP.ListListItems(site_id=SITE_ID, list_id=L["PrepRequests"], fresh=True).payload["value"]
cur = next((x for x in rows if int(x["id"]) == ROW), None)
if not cur:
    set_result({"error": f"PrepRequests row {ROW} not found"}); raise SystemExit
f = cur["fields"]
if not created_by_owner(f):
    why = f"Ignored: this request was not created by you ({who(f)})."
    SP.UpdateListItem(site_id=SITE_ID, list_id=L["PrepRequests"], item_id=str(ROW), fields={"RequestStatus": "Failed", "Summary": why})
    set_result({"refused": why}); raise SystemExit
if not str(f.get("Kind") or "").startswith("Brain") and not str(f.get("MeetingKey") or "").startswith("brain|"):
    set_result({"error": f"Row {ROW} is not an Ask Account Brain request"}); raise SystemExit

data = json.load(open(str(A["file"]))) if A.get("file") else A
ans = str(data.get("answer") or "").strip()
if not ans:
    set_result({"error": "answer is empty"}); raise SystemExit
conf = str(data.get("confidence") or "Medium").capitalize()
if conf not in ("High", "Medium", "Low"): conf = "Medium"

cited_refs = set(re.findall(r"\[([SW]\d+)\]", ans))
clean_sources = []
for s in (data.get("sources") or [])[:24]:
    ref = str(s.get("ref") or "").strip()
    if not ref: continue
    origin = "workiq" if ref.startswith("W") or s.get("origin") == "workiq" else "app"
    fr = str(s.get("freshness") or "Current").capitalize()
    if fr not in ("Current", "Older", "Historical", "Undated"): fr = "Current"
    sc = str(s.get("confidence") or "High").capitalize()
    if sc not in ("High", "Medium", "Low"): sc = "Medium"
    clean_sources.append({
        "ref": ref,
        "origin": origin,
        "kind": str(s.get("kind") or ("Work IQ" if origin == "workiq" else "Context"))[:60],
        "title": str(s.get("title") or "")[:180],
        "text": str(s.get("text") or "")[:280],
        "quote": str(s.get("quote") or "")[:240] if s.get("quote") else None,
        "date": str(s.get("date") or "")[:40],
        "freshness": fr,
        "confidence": sc,
        "cited": ref in cited_refs or bool(s.get("cited")),
        "url": str(s.get("url") or "")[:400] if str(s.get("url") or "").startswith("https://") else "",
    })
    clean_sources[-1] = {k: v for k, v in clean_sources[-1].items() if v not in (None, "") or k in ("ref", "origin", "kind", "title", "text", "date", "freshness", "confidence", "cited")}

payload = {"mode": "cowork", "confidence": conf, "answer": ans[:8000], "sources": clean_sources}
raw = json.dumps(payload)
if len(raw) > 28000:
    for s in payload["sources"]: s["text"] = s.get("text", "")[:140]
    raw = json.dumps(payload)

stamp = local_now().strftime("%b %d, %Y, %I:%M %p").replace(" 0", " ")
SP.UpdateListItem(site_id=SITE_ID, list_id=L["PrepRequests"], item_id=str(ROW),
                  fields={"RequestStatus": "Answered", "SentOn": stamp, "Summary": raw})
set_result({"row": ROW, "confidence": conf, "cited": sorted(cited_refs), "sources": len(clean_sources)})
