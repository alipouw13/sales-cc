"""Add or drop a customer account in one step (no row-by-row deletes).
args:
  {"action": "list"}
  {"action": "add", "name": "<account name>", "external_id": 123456, "domains": ["contoso.com"], "dry": false}
      Adds a "My book" account (or re-activates a dropped one with the same ExternalAccountId) and records its email domains.
  {"action": "drop", "account": <Accounts item ID or exact name>, "dry": false}
      Retires the account: marks it Handed off to "No one (account dropped)" so every sync, prep, email and the impact
      digest skip it, and adds its ExternalAccountId to excluded_external_ids so the CRM sync never re-adds it.
"""
import json, sys, datetime
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP as sp
from cc_config import SITE, SITE_ID, L, MY_BOOK, ACCOUNT_ID_LABEL, CRM_LABEL
from zoneinfo import ZoneInfo

A = args() or {}; ACT = A.get("action", "list"); DRY = bool(A.get("dry"))
CFG_PATH = ".aether/scripts/cc_config.json"
cfg = json.load(open(CFG_PATH, encoding="utf-8")); rules = cfg.setdefault("account_rules", {})
today = datetime.datetime.now(ZoneInfo(cfg["owner"]["timezone"])).date()
TODAY = f"{today.strftime('%b')} {today.day}, {today.year}"

def accounts():
    out, link = [], None
    for _ in range(10):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=SITE_ID, list_id=L["Accounts"], top=1000)
        for v in r.payload.get("value", []):
            f = dict(v["fields"]); f["_id"] = int(v["id"]); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out

ext_of = lambda a: str(int(float(a["ExternalAccountId"]))) if a.get("ExternalAccountId") else ""
acc = [a for a in accounts() if a.get("Book") == MY_BOOK]

if ACT == "list":
    set_result([{"id": a["_id"], "name": a.get("Title"), "external_id": ext_of(a), "status": a.get("HandoffStatus") or "Active",
                 "merged_into": a.get("MergedInto")} for a in sorted(acc, key=lambda x: x["_id"])]); raise SystemExit

if ACT == "drop":
    key = A.get("account")
    hit = [a for a in acc if str(a["_id"]) == str(key) or (a.get("Title") or "").strip().lower() == str(key).strip().lower()]
    if len(hit) != 1:
        set_result({"error": f"Expected one account matching {key!r}, found {len(hit)}", "candidates": [a.get("Title") for a in hit]}); raise SystemExit
    a = hit[0]; ext = ext_of(a)
    plan = {"account": a.get("Title"), "id": a["_id"], "external_id": ext, "will": f"mark Handed off to 'No one (account dropped)' and exclude its {ACCOUNT_ID_LABEL} from the {CRM_LABEL} sync"}
    shared = ext in (rules.get("shared_external_ids") or rules.get("shared_tpids") or {})
    if shared:
        plan["note"] = f"{ACCOUNT_ID_LABEL} is shared with another account, so it is NOT added to excluded_external_ids; the handoff flag alone keeps this account out."
    if DRY: set_result({"dry": True, **plan}); raise SystemExit
    sp.UpdateListItem(site_id=SITE_ID, list_id=L["Accounts"], item_id=str(a["_id"]),
                      fields={"HandoffStatus": "Handed off", "HandoffTo": "No one (account dropped)", "HandoffOn": TODAY})
    if ext and not shared and ext not in [str(x) for x in rules.get("excluded_external_ids", [])]:
        rules.setdefault("excluded_external_ids", []).append(ext); json.dump(cfg, open(CFG_PATH, "w", encoding="utf-8"), indent=2)
    set_result({"dropped": True, **plan}); raise SystemExit

if ACT == "add":
    name = (A.get("name") or "").strip()
    ext = str(A.get("external_id") or "").strip()
    if not name or not ext.isdigit():
        set_result({"error": "add needs a name and a numeric external_id"}); raise SystemExit
    same = [a for a in acc if ext_of(a) == ext and not a.get("MergedInto")]
    out = {"account": name, "external_id": ext, "dry": DRY}
    if not DRY:
        if same:
            a = same[0]; out["reactivated"] = a["_id"]
            if (a.get("HandoffStatus") or "") == "Handed off" and "dropped" in (a.get("HandoffTo") or "").lower():
                sp.UpdateListItem(site_id=SITE_ID, list_id=L["Accounts"], item_id=str(a["_id"]), fields={"HandoffStatus": "", "HandoffTo": "", "HandoffOn": ""})
            else:
                out["note"] = "Account already in your book; nothing to add."
            aid = a["_id"]
        else:
            f = {"Title": name[:255], "Book": MY_BOOK, "ExternalAccountId": float(ext), "ConsumptionKey": ext, "SortOrder": len(acc) + 1}
            r = sp.CreateListItems(site_url=SITE, items=[{"list_id": L["Accounts"], "fields": f}], operation_id=f"acct-add-{ext}")
            x = (r.payload.get("results") or [{}])[0]
            if not x.get("itemId"):
                set_result({**out, "error": f"SharePoint did not create the account: {x.get('httpStatus')} {x.get('errorMessage') or x.get('category')}"}); raise SystemExit
            aid = int(x["itemId"]); out["added"] = aid
        rules["excluded_external_ids"] = [t for t in rules.get("excluded_external_ids", []) if str(t) != ext]
        if A.get("domains"):
            cd = rules.setdefault("customer_domains", {})
            cd[str(aid)] = sorted(set(cd.get(str(aid), []) + [d.lower().strip() for d in A["domains"]]))
        json.dump(cfg, open(CFG_PATH, "w", encoding="utf-8"), indent=2)
    out["next"] = "Pipeline appears after the next 7 AM sync; usage on Monday; stakeholders on Thursday."
    set_result(out); raise SystemExit

set_result({"error": f"unknown action {ACT!r}; use list, add or drop"})
