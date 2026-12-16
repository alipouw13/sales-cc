"""Save distilled account memories and clean up the raw notes they came from.
args: {"file": "working/memory/memories_<date>.json"}  or  {"files": [...]}   (+ "dry": true to report only)
File format (written by the distilling step, see working/runbooks/MEMORY_RUNBOOK.md):
  {"accounts": [{"account_id": 1,
                 "memories": [{"kind": "Commitment", "detail": "...", "people": ["..."], "topics": ["..."],
                               "confidence": "High|Medium|Low", "handoff_safe": true, "customer_safe": false, "private": false,
                               "last_seen": "Nov 16, 2026", "sources": ["Call: <title>, <YYYY-MM-DD>"], "source_refs": ["note:123"]}],
                 "replaces": [{"id": <existing memory id>, "with": <index into memories>, "why": "..."}],
                 "processed_refs": ["note:123", "page:45"]}]}
What it does, per account:
 1. adds each new memory (skips one whose wording already exists, and never brings back one the owner forgot);
 2. marks replaced memories "Replaced" (never a pinned one or one the owner wrote or edited);
 3. saves the raw text of every processed note/page to "Command Center Backend/Memory archive" (one JSON file per run);
 4. marks each processed note/page DistilledOn, and, when it is older than memory.cleanup_after_days and the archive
    upload worked, clears the raw text in the app (call note Takeaways, OneNote page Content) and sets CleanedOn.
    The meeting itself, its one-line summary, attendees and follow-ups stay; Teams transcripts and OneNote are never touched.
Never deletes a row and never touches Customer demo, handed-off or dropped accounts."""
import sys, os, re, json, hashlib, datetime
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args
from sp_shim import SP
from cc_config import *

A = args() or {}
DRY = bool(A.get("dry"))
MEM = CFG.get("memory") or {}
DAYS = int(MEM.get("cleanup_after_days") or 14)
CLEAN = MEM.get("clean_raw", True) is not False
KINDS = ["Commitment", "Decision", "Requirement", "Risk", "Relationship", "Preference", "Competitor", "Context"]
now = local_now(); today = now.date(); TODAY_S = now.strftime("%b %-d, %Y")
cutoff = today - datetime.timedelta(days=DAYS)
files = A.get("files") or [A["file"]]
data = []
for f in files: data += (json.load(open(f)).get("accounts") or [])
out = {"added": 0, "skipped_same": 0, "skipped_forgotten": 0, "replaced": 0, "distilled": 0, "cleaned": 0,
       "archive": None, "by_account": {}, "errors": [], "rejected": []}

def rows(key):
    return [dict(x["fields"], id=int(x["id"])) for x in SP.ListListItems(site_id=SITE_ID, list_id=L[key], fresh=True).payload["value"]]
def norm(s): return re.sub(r"[^a-z0-9 ]", "", re.sub(r"\s+", " ", (s or "").lower())).strip()
def pdate(s):
    for f in ("%b %d, %Y", "%B %d, %Y", "%Y-%m-%d"):
        try: return datetime.datetime.strptime((s or "").strip()[:20].strip(), f).date()
        except ValueError: pass
    return None

accounts = {a["id"]: a for a in rows("Accounts")
            if (a.get("Book") or MY_BOOK) == MY_BOOK and not a.get("MergedInto") and a.get("HandoffStatus") != "Handed off"
            and str(int(a.get("ExternalAccountId") or 0)) not in EXCLUDED_IDS}
mems = rows("AccountMemory")
by_key = {m.get("ItemKey"): m for m in mems if m.get("ItemKey")}
notes = {n["id"]: n for n in rows("Notes")}
pages = {p["id"]: p for p in rows("NotebookPages")}

creates, replace_ops, processed = [], [], []
for acc in data:
    a = int(acc.get("account_id") or 0)
    if a not in accounts:
        out["errors"].append(f"account {a}: not an active My book account, skipped"); continue
    stat = out["by_account"].setdefault(accounts[a].get("Title"), {"added": 0, "replaced": 0, "items": 0})
    new_idx = {}
    for i, m in enumerate(acc.get("memories") or []):
        detail = re.sub(r"\s+", " ", str(m.get("detail") or "")).strip()
        kind = str(m.get("kind") or "Context").strip().title()
        if kind not in KINDS: kind = "Context"
        if len(detail) < 12: out["rejected"].append([a, "too short", detail]); continue
        if len(detail) > 700: detail = detail[:697].rstrip() + "..."
        key = hashlib.sha1(f"{a}|{kind}|{norm(detail)[:220]}".encode()).hexdigest()[:16]
        ex = by_key.get(key)
        if ex:
            if (ex.get("Status") or "") == "Forgotten": out["skipped_forgotten"] += 1
            else: out["skipped_same"] += 1
            new_idx[i] = ex["id"]; continue
        private = bool(m.get("private"))
        ls = str(m.get("last_seen") or "").strip(); lsd = pdate(ls)
        conf = str(m.get("confidence") or "Medium").title()
        refs = [r for r in (m.get("source_refs") or []) if re.fullmatch(r"(note|page|followup|email):\d+|email:.+", str(r))]
        fields = {"Title": detail[:250], "AccountRef": a, "Kind": kind, "Detail": detail,
                  "People": "; ".join(str(p).strip() for p in (m.get("people") or []) if str(p).strip())[:1000],
                  "Topics": "; ".join(str(t).strip() for t in (m.get("topics") or []) if str(t).strip())[:250],
                  "Confidence": conf if conf in ("High", "Medium", "Low") else "Medium", "Status": "Active", "Pinned": False,
                  "Private": private, "HandoffSafe": bool(m.get("handoff_safe")) and not private,
                  "CustomerSafe": bool(m.get("customer_safe")) and not private,
                  "LastSeen": lsd.strftime("%b %-d, %Y") if lsd else TODAY_S, "LastSeenKey": int((lsd or today).strftime("%Y%m%d")),
                  "Sources": "\n".join(str(s) for s in (m.get("sources") or []))[:3000], "SourceRefs": "\n".join(refs)[:2000],
                  "ItemKey": key, "Origin": "Auto"}
        creates.append((a, i, fields)); by_key[key] = {"id": None, "Status": "Active"}
    for r in acc.get("replaces") or []:
        replace_ops.append((a, int(r.get("id") or 0), r.get("with"), str(r.get("why") or "")[:200]))
    for ref in acc.get("processed_refs") or []:
        processed.append((a, str(ref)))
    acc["_new_idx"] = new_idx

if DRY:
    set_result({"would_add": len(creates), "would_replace": len(replace_ops), "would_mark_distilled": len(processed),
                "sample": [c[2] for c in creates[:5]], "rejected": out["rejected"]}); raise SystemExit

# 1) create memories (batches of 20, results checked one by one)
created_ids = {}
for b in range(0, len(creates), 20):
    batch = creates[b:b + 20]
    op = "mem-" + hashlib.sha1(json.dumps([c[2]["ItemKey"] for c in batch]).encode()).hexdigest()[:20]
    try:
        r = SP.CreateListItems(site_url=SITE, operation_id=op, items=[{"list_id": L["AccountMemory"], "fields": c[2]} for c in batch]).payload
        if isinstance(r, str):
            try: r = json.loads(r)
            except Exception: r = {}
        res = (r or {}).get("results") or []
        for (a, i, f), x in zip(batch, res):
            if x.get("itemId"):
                created_ids[(a, i)] = int(x["itemId"]); out["added"] += 1
                out["by_account"][accounts[a].get("Title")]["added"] += 1
            else:
                out["errors"].append(f"memory not saved: {f['Detail'][:80]} ({str(x)[:120]})")
    except Exception as e:
        out["errors"].append(f"create batch {b}: {str(e)[:200]}")

# 2) replaced memories
mem_by_id = {m["id"]: m for m in mems}
for a, mid, idx, why in replace_ops:
    old = mem_by_id.get(mid)
    if not old or int(old.get("AccountRef") or 0) != a: out["errors"].append(f"replace {mid}: not a memory of account {a}"); continue
    if old.get("Pinned") or (old.get("Origin") or "Auto") == "Manual" or (old.get("Status") or "Active") != "Active": continue
    new_id = created_ids.get((a, idx)) if isinstance(idx, int) else None
    if new_id is None and isinstance(idx, int):
        new_id = next((acc["_new_idx"].get(idx) for acc in data if int(acc.get("account_id") or 0) == a and idx in acc.get("_new_idx", {})), None)
    if not new_id: continue
    try:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L["AccountMemory"], item_id=str(mid), fields={"Status": "Replaced", "ReplacedBy": new_id, "EditedOn": TODAY_S})
        out["replaced"] += 1; out["by_account"][accounts[a].get("Title")]["replaced"] += 1
    except Exception as e:
        out["errors"].append(f"replace {mid}: {str(e)[:150]}")

# 3) archive the raw text before cleaning it
archive, targets = [], []
for a, ref in processed:
    kind, _, sid = ref.partition(":")
    if not sid.isdigit(): continue
    rid = int(sid)
    row = (notes if kind == "note" else pages).get(rid) or {}
    if row.get("DistilledOn"): continue   # already done by an earlier (interrupted) run
    if kind == "note" and rid in notes and int(notes[rid].get("AccountRef") or 0) == a:
        n = notes[rid]; d = pdate(n.get("NoteDate"))
        archive.append({"ref": ref, "account": accounts[a].get("Title"), "date": n.get("NoteDate"), "title": n.get("Title"),
                        "body": n.get("Body"), "takeaways": n.get("Takeaways"), "attendees": n.get("Attendees"), "source": n.get("Source")})
        targets.append(("Notes", rid, d, bool((n.get("Takeaways") or "").strip()), a))
    elif kind == "page" and rid in pages and int(pages[rid].get("AccountRef") or 0) == a:
        p = pages[rid]; k = int(p.get("PageDateKey") or 0)
        d = pdate(p.get("PageDate")) or (datetime.date(k // 10000, k // 100 % 100, k % 100) if k > 19000101 else None)
        archive.append({"ref": ref, "account": accounts[a].get("Title"), "date": p.get("PageDate"), "title": p.get("Title"),
                        "notebook": p.get("Notebook"), "section": p.get("Section"), "url": p.get("PageUrl"), "content": p.get("Content")})
        targets.append(("NotebookPages", rid, d, bool((p.get("Content") or "").strip()), a))
archived = False
if archive and CLEAN:
    os.makedirs("working/memory/archive", exist_ok=True)
    name = f"memory-archive-{now.strftime('%Y-%m-%d-%H%M')}.json"
    fp = f"working/memory/archive/{name}"
    json.dump({"saved": now.isoformat(), "items": archive}, open(fp, "w"), ensure_ascii=False, indent=1)
    try:
        fid = CFG["site"].get("memory_archive_folder_id")
        if not fid:
            fr = tools.sharepoint_onedrive_deferred.CreateFolder(drive_id=DRIVE_ID, parent_id=CFG["site"]["backend_folder_id"], folder_name="Memory archive").payload
            m = re.search(r"\*\*ID:\*\*\s*(\S+)", str(fr)) or re.search(r"'id':\s*'([^']+)'", str(fr))
            if not m: raise RuntimeError("could not create the Memory archive folder: " + str(fr)[:150])
            fid = m.group(1)
            cfg = json.load(open(CFG_PATH)); cfg["site"]["memory_archive_folder_id"] = fid
            json.dump(cfg, open(CFG_PATH, "w"), indent=1, ensure_ascii=False)
        tools.sharepoint_onedrive_deferred.UploadFileContent(source_workspace_path=fp, file_name=name, drive_id=DRIVE_ID, parent_id=fid)
        archived = True; out["archive"] = f"Command Center Backend/Memory archive/{name}"
    except Exception as e:
        out["errors"].append(f"archive upload failed, raw notes kept: {str(e)[:200]}")

# 4) mark distilled, clean up old raw text
for lst, rid, d, has_raw, a in targets:
    fields = {"DistilledOn": TODAY_S}
    if CLEAN and archived and has_raw and d and d <= cutoff:
        fields["CleanedOn"] = TODAY_S
        fields["Takeaways" if lst == "Notes" else "Content"] = ""
    try:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L[lst], item_id=str(rid), fields=fields)
        out["distilled"] += 1; out["by_account"][accounts[a].get("Title")]["items"] += 1
        if "CleanedOn" in fields: out["cleaned"] += 1
    except Exception as e:
        out["errors"].append(f"{lst} {rid}: {str(e)[:150]}")
out["stats"] = SP.stats
set_result(out)
