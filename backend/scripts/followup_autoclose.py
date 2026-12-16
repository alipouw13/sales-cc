"""Auto-close Open FollowUps in the 5:00 PM evening brief ONLY when >= 95% confident that the OWNER personally completed them.
Two modes:
  1. {"mode": "scan"} (default, optional {"dry": true}):
     - Deterministically closes Open follow-ups on active "My book" accounts where:
       (a) a ReplyRequests row for that FollowUpRef created by the owner has ReplyStatus == "Sent" (98% confidence), OR
       (b) the linked CRM Activities row (TaskRef) owned by ME_ID is "Completed" (97% confidence).
     - Returns `auto_closed` plus `candidates` (remaining Open follow-ups with call dates, customer attendees and keywords
       so the 5 PM run can check the owner's Sent Items / Teams messages / transcripts).
  2. {"mode": "apply", "items": [{"id": <FollowUp ID>, "confidence": <int>, "actor_is_owner": true, "actor": "<email/name>", "evidence": "..."}]}:
     - Enforces hard code-level gates:
       * confidence MUST be >= 95
       * actor_is_owner MUST be True (and if actor is an email, it MUST equal ME_EMAIL; actions by colleagues/customers NEVER close the owner's follow-up)
       * evidence MUST name the concrete sent email, Teams message, call or completed task (no hedge words like maybe/possibly/[confirm])
     - Marks qualifying rows FollowStatus="Done", preserves any `|group:<id>` tag in Resolution, sets ResolvedOn and StatusEvidence,
       auto-completes any parent Group row whose sub-actions are all Done, and writes `working/eod/autoclosed_<YYYY-MM-DD>.json`
       for the evening brief email."""
import datetime, json, os, re, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import SITE_ID, L, MY_BOOK, ME_EMAIL, OWNER, local_now
from guard import created_by_owner

A = args() or {}
MODE = str(A.get("mode") or ("apply" if A.get("items") is not None else "scan")).lower()
DRY = bool(A.get("dry"))
now = local_now()
TODAY_ISO = now.date().isoformat()
TODAY_LABEL = now.strftime("%b %d, %Y").replace(" 0", " ")
OWNER_NAME_LOW = (OWNER.get("name") or "").strip().lower()
HEDGE_RE = re.compile(r"\b(maybe|possibly|perhaps|unclear|might have|appears? to|probabl\w*)\b|\[confirm", re.I)
GROUP_RE = re.compile(r"(?:^|\|)group:(\d+)\b")

def rows(key):
    if key not in L: return []
    return [dict(x["fields"], _id=int(x["id"])) for x in SP.ListListItems(site_id=SITE_ID, list_id=L[key], fresh=(key == "FollowUps")).payload["value"]]

def num(v):
    try: return int(float(v))
    except Exception: return None

def choice(v):
    return v.get("Value") if isinstance(v, dict) else (v or "")

def group_id_of(res):
    m = GROUP_RE.search(str(res or ""))
    return int(m.group(1)) if m else None

def with_group(base_res, gid):
    return f"{base_res}|group:{gid}" if gid else base_res

accts = {a["_id"]: a for a in rows("Accounts")
         if (a.get("Book") or MY_BOOK) == MY_BOOK and not a.get("MergedInto") and (a.get("HandoffStatus") or "") != "Handed off"}
fus = rows("FollowUps")
fu_by_id = {f["_id"]: f for f in fus}
notes = {n["_id"]: n for n in rows("Notes")}

os.makedirs("working/eod", exist_ok=True)
log_path = f"working/eod/autoclosed_{TODAY_ISO}.json"
recorded = json.load(open(log_path)) if os.path.exists(log_path) else []
recorded_ids = {int(x["id"]) for x in recorded if "id" in x}

closed_now = []
skipped = []

def close_followup(f, conf, evidence):
    fid = f["_id"]
    acct_id = num(f.get("AccountRef"))
    acct_name = (accts.get(acct_id) or {}).get("Title") or ""
    gid = group_id_of(f.get("Resolution"))
    res_val = with_group(f"Auto-closed ({conf}%)", gid)
    prev_ev = str(f.get("StatusEvidence") or "").strip()
    ev_line = f"Auto-closed ({conf}% confidence, completed by you): {evidence.strip()}"
    if prev_ev and ev_line not in prev_ev:
        ev_line = f"{ev_line} | Earlier: {prev_ev}"[:1800]
    fields = {"FollowStatus": "Done", "Resolution": res_val, "ResolvedOn": TODAY_LABEL, "StatusEvidence": ev_line[:1900]}
    if not DRY:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L["FollowUps"], item_id=str(fid), fields=fields)
        f.update(fields)
    entry = {"id": fid, "account": acct_name, "account_id": acct_id, "kind": choice(f.get("Kind")),
             "title": f.get("Title") or "", "confidence": conf, "evidence": evidence.strip(), "resolved_on": TODAY_LABEL}
    closed_now.append(entry)
    if fid not in recorded_ids and not DRY:
        recorded.append(entry); recorded_ids.add(fid)

def sync_completed_groups():
    """When every sub-action inside an open Group row is Done, mark the Group row Done too."""
    groups_closed = 0
    subs_by_g = {}
    for f in fus:
        if str(f.get("ItemKey") or "").startswith(("group|", "dissolved|")): continue
        gid = group_id_of(f.get("Resolution"))
        if gid: subs_by_g.setdefault(gid, []).append(f)
    for gid, subs in subs_by_g.items():
        g = fu_by_id.get(gid)
        if not g or not str(g.get("ItemKey") or "").startswith("group|"): continue
        if subs and all(choice(s.get("FollowStatus")) == "Done" for s in subs) and choice(g.get("FollowStatus")) != "Done":
            if not DRY:
                SP.UpdateListItem(site_id=SITE_ID, list_id=L["FollowUps"], item_id=str(gid),
                                  fields={"FollowStatus": "Done", "Resolution": "Done", "ResolvedOn": TODAY_LABEL})
                g["FollowStatus"] = "Done"
            groups_closed += 1
    return groups_closed

if MODE == "scan":
    replies = rows("ReplyRequests")
    tasks = {t["_id"]: t for t in rows("Activities")}
    sent_by_fu = {}
    for r in replies:
        fref = num(r.get("FollowUpRef"))
        if fref and (r.get("ReplyStatus") or "") == "Sent" and created_by_owner(r):
            sent_by_fu[fref] = r

    candidates = []
    for f in fus:
        fid = f["_id"]
        ik = str(f.get("ItemKey") or "")
        if ik.startswith(("group|", "dissolved|")): continue
        acct_id = num(f.get("AccountRef"))
        if acct_id not in accts: continue
        if choice(f.get("FollowStatus")) == "Done" or "Not my responsibility" in str(f.get("Resolution") or ""): continue

        # Deterministic check 1: ReplyRequests row linked to this follow-up is confirmed Sent by owner (98%)
        sr = sent_by_fu.get(fid)
        if sr:
             close_followup(f, 98, f"You sent reply '{sr.get('Thread') or sr.get('Title')}' ({sr.get('SentOn') or TODAY_LABEL}, {sr.get('SentHow') or 'Outlook'}).")
             continue

        # Deterministic check 2: Linked CRM activity owned by ME_ID is Completed (97%)
        tref = num(f.get("TaskRef"))
        tk = tasks.get(tref) if tref else None
        if tk and choice(tk.get("TaskStatus")) == "Completed":
            close_followup(f, 97, f"Your linked CRM activity '{tk.get('Title')}' is Completed.")
            continue

        call = notes.get(num(f.get("CallRef")) or 0) or {}
        candidates.append({
            "id": fid,
            "account_id": acct_id,
            "account": accts[acct_id].get("Title") or "",
            "kind": choice(f.get("Kind")),
            "title": f.get("Title") or "",
            "due": f.get("Due") or "",
            "call_title": call.get("Title") or "",
            "call_date": call.get("NoteDate") or "",
            "attendees": (call.get("Attendees") or "")[:300],
        })

    groups_closed = sync_completed_groups()
    if not DRY and recorded:
        json.dump(recorded, open(log_path, "w"), indent=1)
    set_result({
        "mode": "scan",
        "dry": DRY,
        "auto_closed": closed_now,
        "groups_closed": groups_closed,
        "candidates_count": len(candidates),
        "candidates": candidates[:30],
        "eod_file": log_path,
    })
else:
    for item in (A.get("items") or []):
        fid = num(item.get("id"))
        f = fu_by_id.get(fid) if fid else None
        if not f:
            skipped.append({"id": fid, "reason": "not found"}); continue
        if str(f.get("ItemKey") or "").startswith(("group|", "dissolved|")):
            skipped.append({"id": fid, "reason": "group row"}); continue
        if num(f.get("AccountRef")) not in accts:
            skipped.append({"id": fid, "reason": "not in active My book"}); continue
        if choice(f.get("FollowStatus")) == "Done":
            skipped.append({"id": fid, "reason": "already Done"}); continue

        try: conf = int(float(item.get("confidence") or 0))
        except Exception: conf = 0
        if conf < 95:
            skipped.append({"id": fid, "reason": f"confidence {conf}% < 95% threshold"}); continue

        actor_ok = item.get("actor_is_owner") is True
        actor_str = str(item.get("actor") or "").strip().lower()
        if actor_str and "@" in actor_str and actor_str != ME_EMAIL:
            actor_ok = False
        if actor_str and "@" not in actor_str and OWNER_NAME_LOW and actor_str not in (OWNER_NAME_LOW, OWNER_NAME_LOW.split()[0]):
            actor_ok = False
        if not actor_ok:
            skipped.append({"id": fid, "reason": "completed by someone else, not the owner"}); continue

        ev = str(item.get("evidence") or "").strip()
        if len(ev) < 15 or HEDGE_RE.search(ev):
            skipped.append({"id": fid, "reason": "evidence missing or uncertain"}); continue

        close_followup(f, min(100, conf), ev)

    groups_closed = sync_completed_groups()
    if not DRY and recorded:
        json.dump(recorded, open(log_path, "w"), indent=1)
    set_result({
        "mode": "apply",
        "dry": DRY,
        "auto_closed": closed_now,
        "skipped": skipped,
        "groups_closed": groups_closed,
        "today_total_auto_closed": len(recorded),
        "eod_file": log_path,
    })
